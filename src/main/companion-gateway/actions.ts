import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { botReplyDisplayParts } from '../../shared/companion-bot-reply';
import { botAppIdSchema, botAppLabels } from '../../shared/companion-apps';
import { botRequestSchema } from '../../shared/companion-bot';
import { fileName } from '../companion-bot/computer-wire';
import { inboundFiles, outboundFiles } from '../companion-bot/linked-contacts';
import type { BotMediaService } from '../companion-bot/media-service';
import type { BotService } from '../companion-bot/service';
import type { BotMessage } from '../companion-bot/types';

export interface GatewayHost {
  bot(): Promise<BotService>;
  media(): Promise<BotMediaService>;
}
export interface GatewayClient { id: string; name: string }
export class GatewayError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
const id = z.string().min(1).max(160);
const taskId = id.describe('taskId returned by companion_send on this connection');
const query = z.string().trim().max(200).refine(text => !text.includes('\0')).optional();
const topicId = id.describe('Topic in this companion’s direct chat, returned by companion_topics or companion_history');
const cursor = z.string().min(1).max(300).refine(value => {
  try { return z.tuple([z.union([z.literal(0), z.literal(1)]), z.string(), z.string()]).safeParse(JSON.parse(value)).success; }
  catch { return false; }
});
const topics = z.strictObject({
  companionId: id, query, favorites: z.boolean().optional(), before: cursor.optional(),
  limit: z.number().int().min(1).max(12).optional(),
});
const sequence = z.number().int().positive().max(Number.MAX_SAFE_INTEGER - 1);
const history = z.strictObject({
  companionId: id, topicId: topicId.optional(), query, before: sequence.optional(),
  limit: z.number().int().min(1).max(20).optional(),
});
const message = z.strictObject({ companionId: id, sequence, offset: z.number().int().nonnegative().optional() });
const apps = z.strictObject({
  companionId: id, action: z.enum(['list', 'enable', 'disable']).optional(),
  appId: botAppIdSchema.optional().describe('Required for enable or disable. The switch affects all topics in this chat.'),
});
const send = z.strictObject({
  companionId: id,
  content: z.string().trim().max(64000),
  topic: z.enum(['new', 'current']).optional().describe('Default: new topic in the real direct chat. current continues the desktop topic.'),
  topicId: topicId.optional(),
  afterTaskId: taskId.optional().describe('Continue this previous task’s topic. Choose only one of topic, topicId or afterTaskId.'),
  requestId: id.optional().describe('Use a unique ID and reuse it on retries to prevent duplicate delivery.'),
  files: z.array(z.strictObject({ name: fileName, base64: z.base64().min(1) })).max(16).optional(),
});
const task = z.strictObject({ taskId, waitSeconds: z.number().int().min(0).max(20).optional() });
const pending = z.strictObject({ companionId: id.optional() });
const approval = z.strictObject({ taskId, approvalId: id, approved: z.boolean() });
const answer = z.strictObject({ taskId, questionId: id, text: z.string().trim().min(1).max(12000) });
const cancel = z.strictObject({ taskId });
const file = z.strictObject({ taskId, fileId: id });

export const operations = {
  list: { schema: z.strictObject({}), description: 'Discover enabled WorldlineBox companions, their public profiles and connected chat apps. Choose by id.' },
  topics: { schema: topics, description: 'List existing direct chat topics including desktop conversations. Optionally search titles with query or filter favorites. Up to 12 per page. Pass nextBefore as before for the next page.' },
  history: { schema: history, description: 'Read direct chat history, optionally filter by topicId and search text or filenames with query. Latest page first, chronological within each page. Pass nextBefore as before for older messages. For truncated text use companion_message.' },
  message: { schema: message, description: 'Read a long history message by its sequence. Use nextOffset as offset until absent.' },
  apps: { schema: apps, description: 'List or directly enable/disable an app for this companion’s direct chat. Changes persist across its topics. To decide an existing app request use companion_approval.' },
  send: { schema: send, description: 'Delegate a task in the actual user chat, with its full agent, workspace, tools, memory and approvals. Returns taskId. Poll companion_task. May affect the computer and use model credits.' },
  task: { schema: task, description: 'Read task, topicId, published answer and files. Poll with waitSeconds: 15 while queued or running. Returns early for questions (companion_answer) and approvals (companion_approval). Resume polling after each decision.' },
  pending: { schema: pending, description: 'Find tasks issued by this token that need answers or approvals, even after reconnecting. Optionally filter by companionId.' },
  approval: { schema: approval, description: 'Decide one live request on your task using approvals[].id as approvalId. Review its action and scope. Only approve with user authorization, otherwise decline or ask. For canRespond=false use DSH on the host.' },
  answer: { schema: answer, description: 'Answer a pending clarification on this task. This cannot approve a permission request.' },
  cancel: { schema: cancel, description: 'Stop a queued or running reply from this connection. Already performed actions remain in effect.' },
  file: { schema: file, description: 'Retrieve one file explicitly delivered in a task reply as base64.' },
};
export const tools = Object.entries(operations).map(([key, op]) => ({
  name: 'companion_' + key, description: op.description,
  inputSchema: z.toJSONSchema(op.schema, { target: 'draft-7', io: 'input' }),
}));

function parse<T>(schema: z.ZodType<T>, args: unknown): T {
  const parsed = schema.safeParse(args);
  if (!parsed.success) throw new GatewayError(400, 'Invalid input: ' + (parsed.error.issues[0]?.path.join('.') || 'check tool schema'));
  return parsed.data;
}

// A task is the durable chat reply itself. Only the originating connector can
// use its ID, even if another client knows the room, message or topic id.
function findOwned(bot: BotService, client: GatewayClient, taskId: string) {
  const event = bot.store.eventForReply(taskId);
  const origin = event && bot.store.getMessage(event.sourceMessageRecordId)?.origin;
  if (!event || event.source !== 'user' || origin?.kind !== 'router' || origin.id !== 'gateway:' + client.id)
    return;
  const message = bot.store.getMessage(taskId);
  if (!message || message.senderId !== event.companionId) return;
  return { event, message };
}

function owned(bot: BotService, client: GatewayClient, taskId: string) {
  const task = findOwned(bot, client, taskId);
  if (!task) throw new GatewayError(404, 'Task not found');
  return task;
}

function direct(bot: BotService, companionId: string, topicId?: string) {
  const person = bot.store.getCompanion(companionId);
  if (!person?.enabled || person.linked || person.id.startsWith('linked-'))
    throw new GatewayError(404, 'Companion unavailable');
  const room = bot.store.openDirect(companionId);
  if (room.kind !== 'direct' || room.meeting || room.dissolvedAt || !room.memberIds.includes('user') || !room.memberIds.includes(companionId))
    throw new GatewayError(404, 'Direct chat unavailable');
  if (topicId) {
    try { bot.gatewayTopic(room.id, topicId); }
    catch { throw new GatewayError(404, 'Topic not found in this chat or no longer available'); }
  }
  return room;
}

function published(message: BotMessage) {
  const parts = botReplyDisplayParts(message.parts ?? []);
  const text = parts.flatMap(part => part.text ? [part.text] : []).join('\n\n');
  return {
    content: text || message.content,
    files: (message.attachments ?? []).map(({ id, name, mimeType, size, sha256 }) => ({ id, name, mimeType, size, sha256 })),
  };
}

function historyItem(bot: BotService, message: BotMessage, topicId?: string, offset = 0, limit = 2000) {
  const { sequence, senderId, senderName, status, createdAt } = message;
  const { content, files } = published(message);
  // Offsets are Unicode code points. Never split an emoji at a page boundary.
  const chars = Array.from(content);
  return { sequence, senderId, senderName, status, createdAt, topicId: topicId ?? bot.gatewayMessageTopic(message),
    content: chars.slice(offset, offset + limit).join(''), files,
    ...(chars.length > offset + limit && { nextOffset: offset + limit }) };
}

function readTask(bot: BotService, client: GatewayClient, taskId: string) {
  const { event, message } = owned(bot, client, taskId);
  const active = message.status === 'queued' || message.status === 'running';
  return {
    taskId, companionId: event.companionId, status: message.status,
    ...(active ? bot.gatewayProgress(event) : {
      topicId: bot.gatewayMessageTopic(message), ...published(message),
      ...(message.status === 'failed' && { error: 'Check this reply in WorldlineBox for details.' }),
    }),
  };
}

export async function callCompanion(host: GatewayHost, client: GatewayClient, action: string, args: unknown, signal: AbortSignal) {
  if (!Object.hasOwn(operations, action)) throw new GatewayError(404, 'Unknown operation');
  signal.throwIfAborted();
  const bot = await host.bot();
  signal.throwIfAborted();
  switch (action) {
    case 'list': {
      parse(operations.list.schema, args);
      return { companions: await bot.gatewayDirectory(), availableApps: botAppLabels,
        mode: 'Direct chat. Send natural-language tasks. Companions can request additional apps in chat.' };
    }
    case 'topics': {
      const input = parse(topics, args);
      const room = direct(bot, input.companionId);
      return bot.gatewayTopics(room.id, input);
    }
    case 'history': {
      const input = parse(history, args);
      const room = direct(bot, input.companionId, input.topicId);
      const options = { topicId: input.topicId, before: input.before, limit: input.limit ?? 10 };
      const page = input.query
        ? bot.store.searchMessages(room.id, { ...options, query: input.query })
        : bot.store.messagesPage(room.id, options);
      if (input.query) page.items.reverse();
      return { messages: page.items.map(item => historyItem(bot, item, input.topicId)), hasMore: page.hasMore, nextBefore: page.nextBefore };
    }
    case 'message': {
      const input = parse(message, args);
      const room = direct(bot, input.companionId);
      const [item] = bot.store.messagesPage(room.id, { before: input.sequence + 1, limit: 1 }).items;
      if (!item || item.sequence !== input.sequence) throw new GatewayError(404, 'Message not found in this chat');
      return historyItem(bot, item, undefined, input.offset, 12000);
    }
    case 'apps': {
      const { companionId, action = 'list', appId } = parse(apps, args);
      if ((action === 'list') === !!appId) throw new GatewayError(400, 'Specify appId only for enable or disable');
      const room = direct(bot, companionId);
      if (appId && (action === 'disable' || !bot.chatAppEnabled(room.id, appId))) {
        try {
          const result = await bot.handle({ type: action === 'enable' ? 'app.connect' : 'app.detach', conversationId: room.id, appId });
          if (!result.ok) throw Error();
        } catch { throw new GatewayError(409, 'Could not change this app. Check its availability in WorldlineBox.'); }
      }
      return { companionId, scope: 'direct-chat', apps: botAppIdSchema.options.map(id =>
        ({ id, label: botAppLabels[id], enabled: bot.chatAppEnabled(room.id, id) })) };
    }
    case 'send': {
      const input = parse(send, args);
      if ((!input.content && !input.files?.length) || [input.topic, input.topicId, input.afterTaskId].filter(Boolean).length > 1)
        throw new GatewayError(400, 'Provide text or files. Use at most one of topic, topicId or afterTaskId.');
      let topicId = input.topicId;
      if (input.afterTaskId) {
        const { event, message } = owned(bot, client, input.afterTaskId);
        topicId = bot.gatewayMessageTopic(message);
        if (!topicId || event.companionId !== input.companionId) throw new GatewayError(409, 'Task belongs to another chat or topic expired');
      }
      const room = direct(bot, input.companionId, topicId);
      const requestId = 'gateway-' + createHash('sha256').update(JSON.stringify([client.id, input.requestId ?? randomUUID()])).digest('hex');
      const files = input.files?.map(item => ({ name: item.name, bytes: Buffer.from(item.base64, 'base64') }));
      const refs = files?.length ? await inboundFiles(await host.media(), room.id, files, signal) : [];
      const request = parse(botRequestSchema, {
        type: 'message.send', conversationId: room.id, requestId, content: input.content,
        ...(topicId ? { topicId } : input.topic !== 'current' ? { newTopic: true } : {}),
        ...(refs.length && { attachmentIds: refs.map(ref => ref.id) }),
      });
      signal.throwIfAborted();
      const result = await bot.handle(request, { kind: 'router', id: 'gateway:' + client.id, label: client.name });
      const reply = result.replyMessageIds?.[0];
      if (!result.ok || !reply) throw new GatewayError(409, 'Message not accepted. Check companion and runtime status.');
      return readTask(bot, client, reply);
    }
    case 'task': {
      const input = parse(task, args);
      const until = Date.now() + (input.waitSeconds ?? 0) * 1000;
      for (;;) {
        signal.throwIfAborted();
        const result = readTask(bot, client, input.taskId);
        if (Date.now() >= until || 'content' in result || result.question || result.needsConfirmation) return result;
        await delay(400, undefined, { signal });
      }
    }
    case 'pending': {
      const { companionId } = parse(pending, args);
      const tasks = [];
      for (const taskId of bot.gatewayPendingIds()) {
        const item = findOwned(bot, client, taskId);
        if (!item || item.message.status !== 'running' || (companionId && item.event.companionId !== companionId)) continue;
        const progress = bot.gatewayProgress(item.event);
        if (progress.question || progress.needsConfirmation)
          tasks.push({ taskId, companionId: item.event.companionId, ...progress });
      }
      return { tasks };
    }
    case 'approval': {
      const input = parse(approval, args);
      const { event } = owned(bot, client, input.taskId);
      const review = bot.gatewayProgress(event).approvals?.find(item => item.id === input.approvalId);
      if (!review) throw new GatewayError(409, 'Approval no longer pending on this task');
      if (!review.canRespond) throw new GatewayError(409, 'This native prompt requires DSH on the host');
      if (!await bot.gatewayRespond(event, input.approvalId, input.approved).catch(() => false))
        throw new GatewayError(409, 'Decision not accepted. Recheck companion_task.');
      return readTask(bot, client, input.taskId);
    }
    case 'answer': {
      const input = parse(answer, args);
      const { event } = owned(bot, client, input.taskId);
      if (!await bot.gatewayRespond(event, input.questionId, input.text).catch(() => false))
        throw new GatewayError(409, 'Answer not accepted. Recheck companion_task.');
      return readTask(bot, client, input.taskId);
    }
    case 'cancel': {
      const input = parse(cancel, args);
      const { message } = owned(bot, client, input.taskId);
      if (['queued', 'running'].includes(message.status)) await bot.handle({ type: 'reply.cancel', messageId: input.taskId });
      return readTask(bot, client, input.taskId);
    }
    case 'file': {
      const input = parse(file, args);
      const { message } = owned(bot, client, input.taskId);
      const ref = message.attachments?.find(item => item.id === input.fileId);
      if (!ref) throw new GatewayError(404, 'File not found');
      const [part] = await outboundFiles(await host.media(), message.conversationId, [ref], signal);
      return { name: ref.name, mimeType: ref.mimeType, base64: part!.bytes.toString('base64') };
    }
    default: throw new GatewayError(404, 'Unknown operation');
  }
}
