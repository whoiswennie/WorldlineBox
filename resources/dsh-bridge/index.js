import http from 'node:http';
import process from 'node:process';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { botProjectDirectory, prepareBotWorkspace, attachBotWorkspace as registerBotWorkspace, botWorkspaceView } from './workspace.js';
import { inspectNativeIdle } from './idle.js';
import { managePluginPage } from './plugin-page.js';
import { registerWorkspaceSessions } from './sessions.js';
import { activityKey, registerContextActivity, nativeActivity, nativeSessionBusy, nativeProjections } from './context.js';
import { nativeTopicStates } from './topics.js';
import { createDiarySession, diaryActivity } from './diary-journal.js';

export const name = 'worldlinebox-bridge';
export const inject = ['loader', 'sessionController', 'workspaceRegistry', 'agents', 'sessions', 'tools', 'agentPresets', 'llm'];
const protocol = 'worldlinebox-native-web-host-v1';
// This resource is distributed independently; keep the default template aligned
// with src/shared/model-budget.ts without importing application-only modules.
const defaultContextWindow = 100000, maxContextChars = 100000;
const modelContextChars = model => Number.isSafeInteger(model?.contextWindow) && model.contextWindow > 0 ? model.contextWindow : defaultContextWindow;
const contextHostId = randomUUID(); let contextRevision = 0;
const textOf = message => (message?.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('');
const contextTextOf = message => typeof message?.content === 'string' ? message.content
  : Array.isArray(message?.content) ? message.content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('') : '';
const contextTextLimit = 12000, contextEntryLimit = 240, contextTotalLimit = 180000;
const scrubContextText = value => String(value ?? '').replaceAll(String.fromCharCode(0), '')
  .replace(/((?:api[_ -]?key|access[_ -]?token|password|secret)\s*[:=]\s*)[^\s,;\]}]+/giu, '$1[已隐藏]')
  .replace(/("(?:api[_ -]?key|access[_ -]?token|password|secret)"\s*:\s*)"[^"]*"/giu, '$1"[已隐藏]"');
const contextJsonText = value => {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  try { return JSON.stringify(value); } catch { return ''; }
};
const contextValueText = value => typeof value === 'string' ? value
  : Array.isArray(value) ? contextTextOf({ content: value })
    : value && typeof value === 'object' && typeof value.text === 'string' ? value.text
      : value && typeof value === 'object' && typeof value.content === 'string' ? value.content : '';
const contextSectionKind = name => {
  const value = String(name ?? '').toLocaleLowerCase();
  if (/(?:vcp|diary|daily|experience|经历|日记|手记)/u.test(value)) return ['daily-experience', '注入的日常经历'];
  if (/(?:topic|bootstrap|话题|主题)/u.test(value)) return ['topic-context', '当前话题背景'];
  if (/(?:memory|记忆)/u.test(value)) return ['memory', '注入的记忆'];
  return ['memory', 'DSH 上下文'];
};
const contextEventTime = event => {
  const value = event?.time;
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
  }
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const numeric = Number(value);
  const date = Number.isFinite(numeric) ? new Date(numeric) : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
};
const contextRequestHeaderText = header => {
  if (!header || typeof header !== 'object') return contextJsonText(header);
  const prompt = header.prompt && typeof header.prompt === 'object' ? header.prompt : header;
  const config = prompt.config ?? header.config;
  const declaredTools = prompt.tools ?? header.tools;
  const tools = Array.isArray(declaredTools) ? declaredTools.map(tool => typeof tool === 'string' ? tool : tool?.name).filter(Boolean) : [];
  const view = {};
  if (prompt.model ?? header.model) view.model = prompt.model ?? header.model;
  if (config && typeof config === 'object') view.config = config;
  if (tools.length) view.tools = tools;
  return contextJsonText(Object.keys(view).length ? view : header);
};
const contextToolCallText = data => {
  const name = data?.name ?? data?.toolName ?? data?.tool?.name ?? '工具';
  const argumentsText = data?.arguments ?? data?.args ?? data?.tool?.arguments;
  const details = contextJsonText(argumentsText);
  return details ? `${String(name)}\n${details}` : String(name);
};
const contextToolResultText = (data, message, knownName) => {
  const name = data?.name ?? data?.toolName ?? message?.name ?? message?.source?.name ?? knownName;
  const detail = contextTextOf(message) || contextValueText(data?.result) || contextValueText(data?.output)
    || contextJsonText(data?.result ?? data?.output ?? data?.error);
  const title = name ? String(name) : '工具';
  return detail ? `${title}\n${detail}` : `${title}\n（无输出）`;
};
/** Build a bounded, text-only view of the exact native events that formed a
 * turn's DSH context. The durable event log remains the authority. */
export function nativeContextTimeline(events, sessionId, now = new Date().toISOString()) {
  const entries = []; let totalChars = 0, truncated = false;
  const sourceLabel = source => typeof source === 'string' ? source : source?.kind ? String(source.kind) : undefined;
  const push = (event, index, part, value) => {
    let text = scrubContextText(contextJsonText(value)).trim(); if (!text) return;
    if (entries.length >= contextEntryLimit || totalChars >= contextTotalLimit) { truncated = true; return; }
    if (text.length > contextTextLimit) { text = text.slice(0, contextTextLimit) + '\n\n[内容已截断]'; truncated = true; }
    const sequence = Number.isSafeInteger(event?.seq) ? event.seq : index;
    const ordinal = Number.isSafeInteger(part.ordinal) ? part.ordinal : 0;
    const id = `${sessionId}:${sequence}:${ordinal}:${index}:${entries.length}`;
    entries.push({ id, sequence, ...(ordinal ? { ordinal } : {}), ...(contextEventTime(event) ? { at: contextEventTime(event) } : {}),
      ...(part.eventType ? { eventType: String(part.eventType) } : {}), ...part.value,
      text, ...(part.source ? { source: String(part.source).slice(0, 160) } : {}) });
    totalChars += text.length;
  };
  const ordered = Array.isArray(events) ? events.map((event, index) => ({ event, index }))
    .filter(item => item.event && typeof item.event === 'object')
    .sort((a, b) => (Number.isSafeInteger(a.event.seq) ? a.event.seq : a.index) - (Number.isSafeInteger(b.event.seq) ? b.event.seq : b.index)) : [];
  const toolNames = new Map();
  for (const { event } of ordered) {
    if (event.type !== 'tool/call' || typeof event.data?.callId !== 'string') continue;
    const name = event.data.name ?? event.data.toolName ?? event.data.tool?.name;
    if (name) toolNames.set(event.data.callId, String(name));
  }
  for (const { event, index } of ordered) {
    const type = String(event.type ?? ''), data = event.data && typeof event.data === 'object' ? event.data : {};
    const message = data.message && typeof data.message === 'object' ? data.message : data;
    const source = data.source ?? message.source;
    const sections = Array.isArray(source?.sections) ? source.sections : [];
    const sectionEvent = { eventType: type };
    if (sections.length) {
      sections.forEach((section, part) => {
        const name = section?.name ?? section?.title ?? `section-${part + 1}`;
        const [kind, title] = contextSectionKind(name);
        push(event, index, { ...sectionEvent, ordinal: part, value: { role: 'context', kind, title }, source: `runtime-context · ${String(name).slice(0, 120)}` },
          section?.text ?? section?.content ?? section?.value);
      });
    }
    const raw = contextTextOf(message);
    let envelope, structuredEnvelope = false;
    if (source?.kind === 'worldlinebox-bot' && raw.trimStart().startsWith('{')) {
      structuredEnvelope = true;
      try { envelope = JSON.parse(raw); } catch { /* A partial private envelope is not displayed. */ }
    }
    const envelopeTopicOrdinal = sections.length + (envelope?.topicBootstrap !== undefined ? 1 : 0);
    if (envelope?.topicBootstrap !== undefined) {
      const topic = contextJsonText(envelope.topicBootstrap);
      if (topic.trim()) push(event, index, { ...sectionEvent, ordinal: sections.length, value: { role: 'context', kind: 'topic-context', title: '当前话题背景' }, source: 'worldlinebox-bot · topic-bootstrap' }, topic);
    }
    if (type === 'developer/message') {
      if (raw.trim() && !(source?.kind === 'runtime-context' && sections.length)) {
        const sourceName = source?.name ?? sourceLabel(source) ?? 'DSH 注入';
        push(event, index, { ...sectionEvent, ordinal: sections.length, value: { role: 'context', kind: contextSectionKind(sourceName)[0], title: `注入 · ${String(sourceName).slice(0, 100)}` }, source: sourceLabel(source) }, raw);
      }
      continue;
    }
    if (type === 'system/message') {
      push(event, index, { ...sectionEvent, ordinal: sections.length, value: { role: 'system', kind: 'system', title: '系统角色与规则' }, source: sourceLabel(source) ?? type }, raw || contextValueText(data.text) || contextValueText(data.prompt));
      continue;
    }
    if (type === 'request/header') {
      push(event, index, { ...sectionEvent, ordinal: sections.length, value: { role: 'system', kind: 'system', title: '请求头 · 模型与工具' }, source: type }, contextRequestHeaderText(data.header));
      continue;
    }
    if (type === 'request/context') {
      push(event, index, { ...sectionEvent, ordinal: sections.length, value: { role: 'context', kind: 'memory', title: '请求上下文' }, source: type },
        contextValueText(data.context) || contextJsonText(data.context ?? data));
      continue;
    }
    if (type === 'user/message') {
      const userText = typeof envelope?.message?.content === 'string' ? envelope.message.content : envelope?.message ? contextTextOf(envelope.message) : raw;
      const isUserMessage = source?.kind === 'user';
      if (source?.kind === 'runtime-context' && sections.length) {
        continue;
      } else if (!isUserMessage && (source?.kind === 'runtime-context' || source?.form === 'snapshot')) {
        if (userText.trim()) push(event, index, { ...sectionEvent, ordinal: envelopeTopicOrdinal, value: { role: 'context', kind: 'memory', title: 'DSH 上下文' }, source: sourceLabel(source) }, userText);
      } else if (userText.trim() && !(source?.kind === 'worldlinebox-bot' && structuredEnvelope && !envelope)
        && !(envelope && (envelope.identity || envelope.delivery || envelope.observation || envelope.privateBriefs) && !envelope.message)) {
        const sourceName = source?.name ?? sourceLabel(source);
        push(event, index, { ...sectionEvent, ordinal: envelopeTopicOrdinal,
          value: { role: isUserMessage ? 'user' : 'context', kind: 'message', title: isUserMessage ? '用户消息' : `注入 · ${String(sourceName ?? 'DSH 上下文').slice(0, 100)}` },
          source: sourceLabel(source) }, userText);
      }
      continue;
    }
    if (type === 'assistant/message') {
      push(event, index, { ...sectionEvent, ordinal: sections.length, value: { role: 'assistant', kind: 'message', title: '伙伴回复' }, source: sourceLabel(source) }, raw); continue;
    }
    if (/summary|compaction|compact/iu.test(type)) {
      push(event, index, { ...sectionEvent, ordinal: sections.length, value: { role: 'summary', kind: 'summary', title: '上下文压缩摘要' }, source: type }, raw || contextValueText(data.summary) || contextValueText(data.text)); continue;
    }
    if (type === 'tool/call') {
      const name = data.name ?? data.toolName ?? data.tool?.name ?? '工具';
      push(event, index, { ...sectionEvent, ordinal: sections.length, value: { role: 'tool', kind: 'tool', title: `工具调用 · ${String(name).slice(0, 120)}` }, source: type }, contextToolCallText(data));
      continue;
    }
    if (type === 'tool/result') {
      const callId = message.toolCallId ?? message.source?.callId;
      const name = data.name ?? data.toolName ?? message.name ?? message.source?.name ?? toolNames.get(callId) ?? '工具';
      push(event, index, { ...sectionEvent, ordinal: sections.length, value: { role: 'tool', kind: 'tool', title: `工具结果 · ${String(name).slice(0, 120)}` }, source: type }, contextToolResultText(data, message, name));
      continue;
    }
    if (/tool|function/iu.test(type)) {
      const name = data.name ?? data.toolName ?? data.tool?.name ?? data.rootCallId ?? '工具';
      const detail = raw || contextValueText(data.result) || contextValueText(data.output) || contextJsonText(data);
      push(event, index, { ...sectionEvent, ordinal: sections.length, value: { role: 'tool', kind: 'tool', title: `工具 · ${String(name).slice(0, 120)}` }, source: type }, detail);
      continue;
    }
    if (/^system(?:\/|$)|system-prompt/iu.test(type)) {
      push(event, index, { ...sectionEvent, ordinal: sections.length, value: { role: 'system', kind: 'system', title: '系统角色与规则' }, source: sourceLabel(source) ?? type }, raw || contextValueText(data.text) || contextValueText(data.prompt)); continue;
    }
  }
  entries.sort((a, b) => a.sequence - b.sequence || (a.ordinal ?? 0) - (b.ordinal ?? 0) || a.id.localeCompare(b.id));
  const lastSummary = entries.reduce((max, entry) => entry.kind === 'summary' ? Math.max(max, entry.sequence) : max, -1);
  const active = entries.map(entry => ({ ...entry, active: lastSummary < 0 || entry.sequence >= lastSummary }));
  return { source: 'dsh-native-context', sessionId: String(sessionId), state: active.length ? 'ready' : 'empty', sampledAt: now,
    entries: active, totalEntries: active.length, ...(truncated ? { truncated: true } : {}) };
}
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const peerWaitNoticeKind = 'worldlinebox-bot-peer-results';
const scopedWorkerTools = ['read', 'read_image', 'write', 'edit', 'present', 'working_directory', 'web_search', 'web_fetch', 'ask_user_question'];
const meetingTool = name => name === 'call_stage' || name === 'call_present';
// A long-lived host already routes through a stable relay. Read the latest
// committed registries before it spawns a new package manager, too.
let packageSourceRevision = -1;
async function refreshShellPackageSources(signal) {
  const relay = process.env.WORLDLINEBOX_CHILD_NETWORK_RELAY;
  if (!relay) return;
  const endpoint = new URL(relay);
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || !endpoint.port ||
      endpoint.username !== 'worldlinebox' || !/^[a-f0-9]{64}$/.test(endpoint.password)) return;
  try {
    const auth = Buffer.from(endpoint.username + ':' + endpoint.password).toString('base64');
    const response = await fetch(endpoint.origin + '/package-sources', { redirect: 'error',
      headers: { 'Proxy-Authorization': 'Basic ' + auth }, signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]) });
    if (!response.ok) { await response.body?.cancel(); return; }
    const sources = await response.json();
    if (Number.isSafeInteger(sources.revision) && sources.revision > packageSourceRevision) {
      process.env.npm_config_registry = sources.npmRegistry;
      process.env.PIP_INDEX_URL = sources.pythonIndex;
      packageSourceRevision = sources.revision;
    }
  } catch { signal.throwIfAborted(); /* An offline host can still run local commands with its launch environment. */ }
}
const managementTools = ['dsh_launcher', 'dsh_plugins_read', 'dsh_plugins_edit'];
// DSH timers deliver to a native session, outside the companion's durable
// schedule, chat inbox and delivery receipts. Keep them for ordinary Web
// agents, never for a companion (including when Box is disconnected).
const nativeScheduleTools = ['schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit'];
const rootHostTools = new Set([...managementTools, 'persona_grow', 'persona_inspect', 'persona_relationships', 'companion_desktop_capture', 'companion_manage', 'companion_configure', 'companion_group', 'chat_retract_message', 'memory_experience']);
for (const name of ['companion_apps','box_capture','box_appearance','global_network']) rootHostTools.add(name);
const rootOnlyTool = name => meetingTool(name) || rootHostTools.has(name);
const rootGuideTopics = new Set(['growth','relationships','stage','capture','create','configure','dsh','plugins','box','network','appearance','experience']);
function childGuide(schema) {
  const topic = schema.parameters?.properties?.topic;
  if (schema.name !== 'companion_guide' || !Array.isArray(topic?.enum)) return schema;
  const options = topic.enum.filter(name => !rootGuideTopics.has(name));
  return { ...schema, description: '查询这个子任务能使用的操作指南。仅可调用实际返回的工具。',
    parameters: { ...schema.parameters, properties: { ...schema.parameters.properties, topic: { ...topic, enum:options } } } };
}
// The bridge ships independently. Keep these names aligned with botAppTools in src/shared/companion-apps.ts.
const applicationToolNames = new Set(['browser', 'asset_manager', 'bilibili_video', 'music', 'music_global_player',
  'dsh_launcher', 'dsh_plugins_read', 'dsh_plugins_edit', 'global_network', 'box_appearance', 'box_capture', 'companion_desktop_capture', 'companion_schedule', 'companion_directory', 'companion_view', 'companion_manage', 'companion_configure', 'companion_group', 'agent_conversations', 'chat_read_message', 'chat_retract_message', 'chat_list_stickers', 'chat_manage_stickers', 'chat_send_sticker', 'companion_contact', 'companion_reply_user', 'message_peer', 'companion_wait', 'world']);
// Compare stable capabilities, not wording or schema versions. A new declaration
// for an existing name replaces its registration at the idle boundary below.
const turnMemoryTool = name => name.startsWith('memory_') || name === 'agent_memory_scopes' || name === 'persona_grow';
const fixedWorkerTools = (tools, changingMemoryScope) => (tools ?? []).map(tool => tool.name).filter(name =>
  !rootOnlyTool(name) && !applicationToolNames.has(name) && !(changingMemoryScope && turnMemoryTool(name))
  && !['chat_list_files', 'companion_recognize_audio', 'companion_guide', 'chat_retract_message'].includes(name)).sort();
// A new topic must be able to keep an agreement or inspect a supplied VCP
// citation on its first step. The current audience's allowlist still applies.
const initialCompanionTools = new Set(['companion_apps', 'companion_guide', 'chat_ask_user',
  'memory_search', 'memory_write', 'memory_recall_details', 'call_present', 'chat_list_files']);

// DSH takes an immutable ToolStep before each request. Registering a tool after
// a guide response makes it callable on the *next* step, both on native routes
// with tool-addition and on adapters which send the entire active schema list.
// The task's live schemas remain the only authority, never history/guide text.
function companionToolSelection(agent, schemas, previous, additions = []) {
  const allowed = new Map(schemas.map(schema => [schema.name, schema]));
  if (!allowed.has('companion_guide')) return schemas;
  // Restore only this session's previous guided declarations. Legacy sessions
  // declared every tool. Do not accidentally keep their entire eager catalog.
  const names = previous ?? agent.session.requestHeader?.()?.tools?.map(tool => tool.name) ?? [];
  const visible = new Set(names.includes('companion_guide') ? names : []);
  for (const name of allowed.keys()) {
    // Meetings keep their short first speech step. Their memory guide can
    // still enable diary writing on the following step.
    if (name === 'memory_write' && allowed.has('call_present')) continue;
    if (initialCompanionTools.has(name)) visible.add(name);
  }
  for (const name of additions) visible.add(name);
  return [...visible].map(name => allowed.get(name)).filter(Boolean);
}
function guidedToolNames(result, args, allowed) {
  if (!result || typeof result.guide !== 'string' || !result.guide.trim() || typeof args?.topic !== 'string'
    || result.topic !== args.topic || !Array.isArray(result.tools)) return [];
  return [...new Set(result.tools.filter(name => allowed.some(schema => schema.name === name)))];
}
const diaryLane = bot => bot?.role === 'brain' && (bot.laneId?.startsWith('presence-diary-') || bot.laneId?.startsWith('experience-diary-'));
const privateMemoryLane = bot => diaryLane(bot) || (bot?.role === 'brain' && bot.laneId?.startsWith('persona-reflection-')
  && bot.audience?.kind === 'direct' && bot.audience.purpose === 'memory-work' && !bot.tools.length);
const diaryReadTools = new Set(['presence_records', 'memory_search', 'memory_list', 'memory_note', 'memory_recall_details']);
/** One coherent observation per native model attempt. Frames are transport
 * fragments, not Agent Loop phases; publish cumulative snapshots at a UI rate. */
export function observeAssistantStream(record, nativeSessionId, frame, publish, now = Date.now()) {
  record.streams ??= new Map();
  if (frame.type === 'start') {
    record.streams.set(nativeSessionId, { id: randomUUID(), attemptId: frame.attemptId, nativeTurn: frame.turn, nativeStep: frame.step,
      text: '', reasoning: '', lastTextPublish: -Infinity, lastReasoningPublish: -Infinity });
    return;
  }
  const stream = record.streams.get(nativeSessionId);
  if (!stream || frame.attemptId !== undefined && stream.attemptId !== frame.attemptId) return;
  const identity = { streamId: stream.id, nativeSessionId, nativeTurn: stream.nativeTurn, nativeStep: stream.nativeStep };
  const reasoning = outputState => publish({ ...identity, type: 'reasoning', stage: 'message', text: stream.reasoning,
    textMode: 'snapshot', outputState, summary: outputState === 'draft' ? '正在思考' : '思考' });
  if (frame.type === 'chunk' && frame.chunk.type === 'reasoning-delta') {
    stream.reasoning += frame.chunk.text;
    if (now - stream.lastReasoningPublish >= 100) { stream.lastReasoningPublish = now; reasoning('draft'); }
  } else if (frame.type === 'chunk' && frame.chunk.type === 'text-delta') {
    stream.text += frame.chunk.text;
    if (now - stream.lastTextPublish >= 100) {
      stream.lastTextPublish = now; publish({ ...identity, type: nativeSessionId === record.id ? 'text_stream' : 'child_text_stream',
        text: stream.text, textMode: 'snapshot', outputState: 'draft' });
    }
  } else if (frame.type === 'end' && stream.reasoning) {
    reasoning(frame.outcome?.kind === 'committed' && frame.outcome.eventType === 'assistant/message' ? 'committed' : 'abandoned');
  }
}
/** Preserve every committed user-facing message and native delivery in order.
 * Reasoning and tool payloads stay in the trace, independent of answer position. */
export function workerOutputFromEvents(events, { eventId, startMessageId, maxChars = 128000 }) {
  if (!Number.isSafeInteger(maxChars) || maxChars < 256 || maxChars > 131072) throw new Error('Invalid worker output preview budget.');
  const messageId = startMessageId ?? 'worldlinebox-bot:' + eventId;
  const start = events.findIndex(event => event.type === 'user/message' && event.data.id === messageId);
  if (start < 0) return { text: '', totalChars: 0, truncated: false, messages: 0,outputs:[] };
  const outputs=[], peerWaitCalls = new Set(), presentationCalls = new Set();
  let messages=0, receivedPeerReceipt, peerResultsReceipt;
  for (const event of events.slice(start + 1)) {
    if (event.type === 'user/message' && (event.data.source?.kind === 'worldlinebox-bot'
      || startMessageId && ['worldlinebox-bot-task-continuation', 'worldlinebox-bot-guidance'].includes(event.data.source?.kind))) break;
    if (event.type === 'tool/call' && event.data.name === 'companion_wait') peerWaitCalls.add(event.data.callId);
    if (event.type === 'tool/call' && event.data.name === 'call_present') presentationCalls.add(event.data.callId);
    if (event.type === 'tool/result' && event.data.message?.isError !== true && presentationCalls.has(event.data.message?.toolCallId)
      && (event.surfaceOp === undefined || event.surfaceOp === 'append')) {
      try {
        const result = JSON.parse(textOf(event.data.message));
        if (Number.isSafeInteger(result?.accepted) && result.accepted > 0 && Array.isArray(result.segmentIds) && result.segmentIds.length === result.accepted) {
          peerResultsReceipt = receivedPeerReceipt ?? peerResultsReceipt;
        }
      } catch { /* Only a verified publication proves the peer results were used. */ }
    }
    const peerResultMessage = event.type === 'user/message' && event.data.source?.kind === peerWaitNoticeKind ? event.data
      : event.type === 'tool/result' && event.data.message?.isError !== true && peerWaitCalls.has(event.data.message?.toolCallId) ? event.data.message : undefined;
    if (peerResultMessage && (event.surfaceOp === undefined || event.surfaceOp === 'append')) {
      try {
        const result = JSON.parse(textOf(peerResultMessage));
        if (result?.status === 'ready' && /^[a-f0-9]{64}$/.test(result.receipt)) receivedPeerReceipt = result.receipt;
      } catch { /* A truncated or spilled tool result cannot prove delivery. */ }
    }
    if (event.type === 'assistant/message' && event.data.interrupted !== true
      && (event.surfaceOp === undefined || event.surfaceOp === 'append')) {
      const body = textOf(event.data.message);
      if (body.trim()) {
        outputs.push({id:'native-text-'+event.seq,sequence:event.seq,text:body}); messages++;
        peerResultsReceipt = receivedPeerReceipt;
      }
    }
    if(event.type==='deliverables/presented')outputs.push({id:'native-files-'+event.seq,sequence:event.seq,files:event.data.files});
  }
  const text=outputs.filter(part=>part.text).map(part=>part.text).join('\n\n');
  return { text, totalChars: text.length, truncated: false, messages, outputs, ...(peerResultsReceipt ? { peerResultsReceipt } : {}) };
}
/** Public DSH meter projections only: no prompts, tools or credentials. */
export function nativeContextSample(sessionId,result,now=new Date().toISOString(),agent){
  const values=result?.values??{},pick=(value,keys)=>{
    if(!value||typeof value!=='object')return;
    return Object.fromEntries(keys.filter(key=>Number.isSafeInteger(value[key])&&value[key]>=0).map(key=>[key,value[key]]));
  };
  const pressure=pick(values.contextPressure,['pressureTokens','projectedTokens','contextWindow']);if(pressure?.contextWindow===0)delete pressure.contextWindow;
  const breakdown=pick(values.contextBreakdown,['systemTokens','toolsTokens','messageTokens']),usage=pick(values.tokenUsage,['uncachedInputTokens','outputTokens','cacheReadTokens','cacheWriteTokens']);
  return{source:'dsh-native-projections',sessionId,observation:{hostId:contextHostId,revision:++contextRevision},state:result?.kind==='unsupported'?'unsupported':!result?'empty':result.kind==='migration-required'?'migration-required':'ready',sampledAt:now,
    ...(Number.isSafeInteger(result?.asOfSeq)?{asOfSeq:result.asOfSeq}:{}),...(pressure?{pressure}:{}),
    ...(breakdown&&Object.keys(breakdown).length===3?{breakdown}:{}),...(usage&&Object.keys(usage).length===4?{usage}:{}),
    ...(nativeActivity(values,agent)?{activity:nativeActivity(values,agent)}:{})};
}
/** Reference data is selected from actual native registrations, never from
 * installed-package counts. Schemas are disclosed only by the detail query. */
export function capabilityCatalogPage(tools, skills, query) {
  const category = query.category ?? 'all', offset = query.offset ?? 0, limit = query.limit ?? 20;
  if (!['tool', 'skill', 'all'].includes(category) || typeof (query.query ?? '') !== 'string' || (query.query?.length ?? 0) > 200
    || !Number.isSafeInteger(offset) || offset < 0 || offset > 1000000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 30) throw new Error('Invalid capability catalog page.');
  const search = (query.query ?? '').trim().toLocaleLowerCase();
  const entries = [...(category === 'skill' ? [] : tools.map(tool => ({ kind: 'tool', name: tool.name, description: String(tool.description ?? '').slice(0, 2000) }))),
    ...(category === 'tool' ? [] : skills.map(skill => ({ kind: 'skill', name: skill.name, description: String(skill.description ?? '').slice(0, 2000) })))];
  const selected = entries.filter(entry => !search || (entry.name + ' ' + entry.description).toLocaleLowerCase().includes(search))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  return { kind: 'catalog', category, ...(query.query ? { query: query.query } : {}), offset, limit, total: selected.length,
    items: selected.slice(offset, offset + limit), ...(offset + limit < selected.length ? { nextOffset: offset + limit } : {}),
    source: 'native-agent-scope', trust: 'capability_reference_data' };
}
const setWorkerAccess = (agent, full) => {
  if (full) {
    // Select the official per-Session bundle (sandbox + approval), never its
    // process/user default. A sandbox event alone leaves the old ask policy.
    agent.ctx.get('permissionPresets').set(agent.session, 'danger-full-access');
  } else agent.session.append('sandbox/mode', { mode: 'workspace-write' });
};
const botTerminalError = record => record.lastError || (record.reason?.kind === 'max-tokens'
  ? '执行器已达到本任务的连续输出预算，已保留当前进展；任务尚未完成。'
  : record.reason?.kind === 'error' ? String(record.reason.error?.message || '执行器模型请求失败。')
    : 'Native companion turn failed.');

/** The maintained DSH pi-ai adapter owns wire serialization, streaming,
 * native tool history, replay metadata and cancellation. Secrets stay in the
 * profile snapshot closure, never Session events or plugin configuration. */
export async function createBotProvider(ctx, diaryFrames = new Map(), restrictedTurn = () => undefined) {
  const [{ PiAiAdapter }, { openAICompletionsApi }, { resolveImageAttachmentAccess }] = await Promise.all([
    import('@deepseek-ai/dsh-llm-pi-ai'), import('@earendil-works/pi-ai/api/openai-completions.lazy'), import('@deepseek-ai/dsh-llm'),
  ]);
  let profiles = new Map(), registration;
  const secrets = new WeakMap();
  // The application supplies OpenAI-compatible routes with one system slot.
  // Project DSH's authoritative sections *before* pi-ai lowers later systems
  // into user reminders and drops their source metadata. Preserve the route
  // and credential snapshot captured by the native prepared call.
  const project = options => projectCompanionRequest(options, restrictedTurn(options.sessionId), diaryFrames.get(options.sessionId)?.experiences);
  class CompanionAdapter extends PiAiAdapter {
    async prepareCall(...args) {
      const call = await super.prepareCall(...args);
      return { ...call, stream: options => call.stream(project(options)) };
    }
    stream(options) { return super.stream(project(options)); }
  }
  const adapter = new CompanionAdapter({
    profiles: () => profiles,
    resolveApiKey: async (_provider, profile) => secrets.get(profile),
    resolveAttachments: () => ctx.get('attachments'),
    resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(attachments, hostPath => ctx.get('fs')?.processPathFromHostPath(hostPath), ref),
    auth: { credentials: { read: async () => undefined, list: async () => [],
      modify: async () => { throw new Error('Companion model credentials are managed by WorldlineBox.'); }, delete: async () => {} },
    authContext: { env: async () => undefined, fileExists: async () => false } },
  });
  return {
    configure(model) {
      if (!model || model.apiFormat !== 'openai_chat') throw new Error('Companion DSH model currently requires openai_chat; select an OpenAI-compatible endpoint.');
      if (typeof model.model !== 'string' || !model.model.trim() || typeof model.baseUrl !== 'string'
        || !['http:', 'https:'].includes(new URL(model.baseUrl).protocol) || typeof model.apiKey !== 'string' || !model.apiKey.trim()) throw new Error('Companion model endpoint or credential is unavailable.');
      const capacity = model.contextWindow ?? defaultContextWindow, output = model.maxTokens ?? Math.min(model.maxOutputTokens ?? 16384, 16384, Math.floor(capacity / 4));
      if (!Number.isSafeInteger(capacity) || capacity < 8192 || !Number.isSafeInteger(output) || output < 1 || output >= capacity) throw new Error('Invalid companion model budget.');
      if (model.maxOutputTokens !== undefined && (!Number.isSafeInteger(model.maxOutputTokens) || model.maxOutputTokens < output)) throw new Error('Companion output exceeds the verified provider limit.');
      const baseUrl = model.baseUrl.replace(/\/+$/, '');
      const provider = 'worldlinebox-bot-' + createHash('sha256').update(JSON.stringify([baseUrl, model.model, capacity, output])).digest('hex').slice(0, 20);
      const api = openAICompletionsApi();
      // Unknown OpenAI-compatible routes must be allowed to attempt native
      // image input; the provider, not a model-name table, decides support.
      // An explicit negative or discovered text-only declaration stays text-only.
      const imageInput = model.imageSupport !== 'unsupported' && (!Array.isArray(model.inputModalities) || model.inputModalities.includes('image'));
      const descriptor = { id: model.model, name: model.model, provider, api: 'openai-completions', baseUrl,
        reasoning: false, input: imageInput ? ['text', 'image'] : ['text'], contextWindow: capacity, maxTokens: output,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: false, maxTokensField: 'max_tokens' } };
      const piProvider = { id: provider, name: 'WorldlineBox companion', baseUrl,
        auth: { apiKey: { name: 'WorldlineBox', resolve: async ({ credential }) => ({ auth: credential?.key ? { apiKey: credential.key } : {}, source: 'WorldlineBox' }) } },
        getModels: () => [descriptor],
        stream: (model, context, options) => api.stream(model, projectDiaryFrames(context, options?.sessionId, diaryFrames), options),
        streamSimple: (model, context, options) => api.streamSimple(model, projectDiaryFrames(context, options?.sessionId, diaryFrames), options) };
      const profile = { provider, displayName: 'WorldlineBox companion', piProvider,
        modelErrors: new Map(), configuredMaxTokens: new Map([[model.model, output]]),
        // This adapter supplies a resolved pi-ai route directly. Newer DSH
        // uses its resolved image fields when serializing native attachments.
        streamIdleTimeoutMs: 120000, maxRequestImageBytes: 4 * 1024 * 1024, requestImagePixelBudget: 2560 * 1600,
        requestImageMaxBytes: 1536 * 1024, maxImageBytes: 1536 * 1024, maxRequestImages: 50,
        imageOffloadCountQuantum: 10, requestImageBudgetCount: 6,
        // Let DSH retry only the failed model request, never the user turn or
        // a completed launcher tool. pi-ai maps HTTP 522 to SERVER.
        retryPolicy: { mode: 'normal', maxRetries: 2, retryableCodes: ['TRANSPORT', 'NETWORK', 'TIMEOUT', 'RATE_LIMIT', 'SERVER', 'HTTP_522'], initialDelayMs: 500, maxDelayMs: 3000, jitterRatio: 0.1 } };
      secrets.set(profile, model.apiKey);
      profiles = new Map(profiles).set(provider, profile);
      if (!registration) registration = ctx.llm.registerAdapter([...profiles.keys()], adapter);
      else registration.replace([...profiles.keys()]);
      return { provider, model: model.model };
    },
    close() { registration?.(); profiles = new Map(); },
  };
}

// Complete replacement prompts can occur throughout the history.
// Never interpret message text as an instruction marker.
// All state comes from this request's own immutable Session snapshot.
export function projectCompanionRequest(options, restricted, experiences) {
  // A short receipt is the only durable tool result. Only a live inference
  // receives a transport marker. Compaction can never resolve that receipt.
  if (experiences?.size && !restricted && options.purpose !== 'compaction') {
    options = { ...options, messages: options.messages.map(message => {
      const page = message.role === 'tool' && !message.isError && experiences.get(message.toolCallId);
      if (!page || textOf(message) !== page.receipt) return message;
      return { ...message, content: [{ type: 'text', text: page.marker }] };
    }) };
  }
  if (restricted) {
    // Keep visible dialogue. Older tool outputs, replay reasoning, summaries
    // and snapshots may include evidence admitted under a wider scope. The
    // current event can still use its own authorized tool results on retry.
    const start = options.messages.findIndex(m => m.role === 'user' && m.id === 'worldlinebox-bot:' + restricted.eventId);
    const filtered = options.messages.flatMap((message, index) => {
      const source = message.source;
      if (source?.kind === 'compact-checkpoint') return [];
      if (source?.kind === 'runtime-context' && source.sections?.some(s => s.name === 'vcp-memory')) {
        if (options.purpose === 'compaction' || !restricted.memoryContext ||
            !source.sections.some(s => s.name === 'vcp-memory' && s.text === restricted.memoryContext)) return [];
      }
      if (start < 0 || index < start) {
        if (message.role === 'tool') return [];
        if (message.role === 'assistant') {
          const content = message.content.filter(part => part.type === 'text');
          const visible = { ...source };
          delete visible.replayState;
          return content.length ? [{ ...message, content, source: visible }] : [];
        }
      }
      return [message];
    });
    options = { ...options, messages: filtered };
  }
  const { messages } = options;
  const isPrompt = message => message.role === 'system' && message.source?.kind === 'system-prompt';
  // 0.4 replays the historical header for compaction. A previous companion
  // persona can advertise revoked apps and instruct the summarizer to chat.
  // Leave DSH's own checkpoint instructions and all conversation facts intact.
  if (options.purpose === 'compaction') {
    return { ...options, tools: [], messages: messages.filter(message =>
      !(isPrompt(message) && message.source.complete && message.source.sections?.length === 1
        && message.source.sections[0].name === 'worldlinebox-companion')) };
  }
  const isSnapshot = message => message.role === 'user' && message.source?.kind === 'runtime-context'
    && message.source.form === 'snapshot' && Array.isArray(message.source.sections);
  const reset = messages.findLastIndex(message => isPrompt(message) && message.source.reset === true);
  const prompt = messages[reset];
  const sections = prompt?.source?.sections;
  const section = prompt?.source?.complete === true && sections?.length === 1 && sections[0];
  const block = section && section.state === 'active' && section.name === 'worldlinebox-companion'
    && prompt.content[section.contentIndex];
  const snapshot = messages.findLastIndex(isSnapshot);
  const replace = reset > 0 && block?.type === 'text';
  const stale = snapshot > 0 && messages.some((message, index) => index < snapshot && isSnapshot(message)
    && message.source.sections.some(item => item.name === 'vcp-memory'));
  if (!replace && !stale) return options;
  const projected = messages.filter((message, index) =>
    !(replace && index <= reset && isPrompt(message)) && !(stale && index < snapshot && isSnapshot(message)));
  if (replace) projected.unshift({ ...prompt, content: [block],
    source: { ...prompt.source, sections: [{ ...section, contentIndex: 0 }] } });
  return { ...options, messages: projected };
}

// The Agent sees an opaque anchor. Substitute the original prompt immediately
// before transport, after native journaling, projections and compaction.
export function projectDiaryFrames(context, sessionId, frames) {
  const input = frames.get(sessionId);
  const prefix = '[worldlinebox-diary-frame:' + sessionId + ':';
  const expired = text => typeof text === 'string' && text.startsWith(prefix) && text.endsWith(']');
  const lastUser = context.messages.findLastIndex(message => message.role === 'user');
  let found = false;
  const messages = context.messages.map((message, index) => {
    const source = message.role === 'toolResult' ? input?.experiences?.get(message.toolCallId) ?? input?.page : message.role === 'user' ? input : undefined;
    if (!source && message.role !== 'user') return message;
    const content = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content;
    if (source?.marker && content.some(part => part.type === 'text' && (part.text === source.marker ||
      message.role === 'toolResult' && part.text === JSON.stringify(source.marker)))) {
      found = true;
      return { ...message, content: [{ type: 'text', text: source.text }, ...source.images.map(image => ({ type: 'image', mimeType: 'image/jpeg', data: image.data }))] };
    }
    if (message.role !== 'user' || !content.some(part => part.type === 'text' && expired(part.text))) return message;
    // After a completed observation later conversations (including compaction)
    // see only its place in the dialogue. An interrupted observation must wait
    // for the caller to supply the matching materials before it can proceed.
    if (index === lastUser && !context.messages.slice(index + 1).some(item => item.role === 'assistant' && item.stopReason === 'stop'))
      throw Error('Companion observation must be restored before resuming.');
    found = true;
    const anchor = content.find(part => part.type === 'text' && expired(part.text)).text;
    const question = anchor.indexOf('【手机镜头提问】');
    return { ...message, content: [{ type: 'text', text: question < 0 ? '先前的一次陪伴观察已结束。' : anchor.slice(question, -1) }] };
  });
  // Native compaction can produce a request that omits the original prompt
  // or page. Only inject pixels into the message that actually requested them.
  return found ? { ...context, messages } : context;
}

function validObservationImages(images) {
  return Array.isArray(images)
    && images.every(image => typeof image?.data === 'string' && image.data.length > 0 && typeof image.name === 'string' && image.name.length <= 160)
    && images.reduce((total, image) => total + image.data.length, 0) <= Math.ceil(4 * 1024 * 1024 / 3) * 4 + 16;
}

const experiencePageLimit = 24;
function mayReadExperience(record) {
  const { bot } = record;
  return !record.callbackOwner && bot.role === 'worker' && bot.audience?.kind === 'direct' && !bot.memoryRestricted &&
    !bot.visibleWorkerTools && bot.workerTools?.some(tool => tool.name === 'memory_experience');
}
function experienceReceipt(record, callId) {
  return { reference: createHash('sha256').update(JSON.stringify([record.id, record.bot.eventId, callId])).digest('hex').slice(0, 24),
    notice: '临时查阅仅供原轮使用，这里未保存内容。仍需核实时请重新调用 memory_experience 的 read。' };
}
// Publish a receipt, never the material. Keep a separate volatile page for
// each successful read, including text-only pages. Older pages that no longer
// fit the carrier's budget resolve to the same readable expiry notice.
function experiencePageResult(record, callId, result, frames) {
  const { observationImages: images = [], ...data } = result ?? {};
  if (!validObservationImages(images) || images.length > 6) throw Error('Invalid experience evidence page.');
  const text = JSON.stringify(Object.keys(data).length || images.length ? data : { available: false, reason: '这次没有可读的经历。' });
  if (text.length > 65536) throw Error('这次查阅的内容过多，请缩小时间范围。');
  const { eventId } = record.bot;
  if (frames.get(record.id)?.eventId !== eventId) frames.set(record.id, { eventId });
  const input = frames.get(record.id);
  const pages = input.experiences ??= new Map();
  const receipt = experienceReceipt(record, callId);
  pages.set(callId, { receipt: JSON.stringify(receipt), marker: '[experience-' + randomUUID() + ']', text, images });
  while (pages.size > 1) {
    const kept = [...pages.values()];
    if (kept.length <= experiencePageLimit && kept.reduce((n, page) => n + page.text.length, 0) <= 131072
      && validObservationImages(kept.flatMap(page => page.images))) break;
    pages.delete(pages.keys().next().value);
  }
  return receipt;
}

// The diary Session itself is volatile, including tool arguments and assistant
// reasoning. Keep only the current visual page alive across native tool steps.
function diaryPageResult(record, callId, result, frames) {
  if (!result || !Object.hasOwn(result, 'observationImages')) return result;
  const { observationImages, ...metadata } = result;
  if (!validObservationImages(observationImages)) throw Error('Invalid diary evidence page.');
  if (!observationImages.length) return metadata;
  const marker = '[worldlinebox-diary-page:' + record.id + ':' + callId + ']';
  const input = frames.get(record.id);
  if (input?.eventId !== record.bot.eventId) throw Error('The diary evidence lease has ended.');
  input.page = { marker, text: JSON.stringify(metadata), images: observationImages };
  return marker;
}


/** Ephemeral application routes are not native profile configuration. A Web
 * resume after Host restart must use a configured native default when that
 * route is gone, rather than persisting a dead adapter identity forever. */
export function restoreWorkbenchModel(ctx, agent) {
  const selection = agent.model?.current?.();
  if (!selection?.provider?.startsWith('worldlinebox-bot-')) return;
  const providers = ctx.llm.listProviders();
  if (providers.some(provider => provider.id === selection.provider)) return;
  const fallback = ctx.get('agentDefaultModel')?.currentSelection();
  if (fallback?.model && providers.some(provider => provider.id === fallback.provider)) agent.model.select(fallback);
}

function receiptDirectory(record) {
  // Existing diary admissions and their acknowledgements live here even
  // when the native workbench project is the companion's chat workspace.
  const id = path.basename(record.cwd), parent = path.dirname(record.cwd);
  const cwd = diaryLane(record.bot ?? record) && path.basename(parent) === 'workspaces' && /^[a-f0-9]{64}$/.test(id)
    ? path.join(path.dirname(parent), 'presence-learning', id) : record.cwd;
  return path.join(cwd, '.worldlinebox-brain');
}
const botReceiptPath = (record, eventId) => path.join(receiptDirectory(record), createHash('sha256').update(eventId).digest('hex') + '.json');
/** Idempotent steering shares the native inbox/log admission semantics. A
 * prepared receipt must be reconciled before a finished task can reject it. */
export async function deliverBotGuidance(record,input,{read,write,flush,freezeMessage}){
  const key=input.eventId+':guidance:'+input.messageId,prior=await read(key);
  const fingerprint=createHash('sha256').update(input.text).digest('hex');
  if(prior?.fingerprint&&prior.fingerprint!==fingerprint)throw Error('Task guidance ID has different content.');
  if(prior?.mode&&prior.mode!==input.mode)throw Error('Task guidance ID has different delivery mode.');
  if(prior?.status==='accepted')return {accepted:true};
  if(prior?.status==='not-admitted')return {accepted:false};
  const id='worldlinebox-bot:'+key;
  const already=prior&&(record.agent.session.snapshotEvents().some(event=>event.type==='user/message'&&event.data.id===id)
    ||[...record.agent.inbox.nextTurn,...record.agent.inbox.nextStep].some(message=>message.id===id));
  if(!already){
    const running = () => record.bot.eventId === input.eventId && record.status === 'running' && record.agent.status !== 'idle';
    const receipt = {eventId:key,sessionId:record.id,fingerprint,mode:input.mode,messageId:id};
    if (!running()) {
      if (prior?.status === 'prepared') await write({...receipt,status:'not-admitted'});
      return {accepted:false};
    }
    const message=freezeMessage({id,role:'user',content:[{type:'text',text:input.text}],source:{kind:'worldlinebox-bot-guidance',form:'relay',...(record.bot.audience?{worldlineboxAudience:record.bot.audience}:{})}});
    await write({...receipt,status:'prepared'});
    // A final model step can finish while the prepared receipt is being written.
    if (!running()) { await write({...receipt,status:'not-admitted'}); return {accepted:false}; }
    if(input.mode==='steer')record.agent.steer(message);else record.agent.followup(message);
    record.revision++;
  }
  await flush(record.agent.session);await write({eventId:key,sessionId:record.id,status:'accepted',fingerprint,mode:input.mode,messageId:id});
  return {accepted:true};
}
/** The preset's /compact command owns its isolated native compaction service.
 * Pair it with a stable command id so a lost HTTP response cannot compact twice. */
export async function compactBotTopic(record,requestId,{read,write,flush,findCommand}){
  const key='manual-compact:'+requestId,prior=await read(key);
  if(prior?.status==='complete')return {compacted:prior.compacted,...(prior.error?{error:prior.error}:{})};
  const commandId='cmd-worldlinebox-'+createHash('sha256').update(requestId).digest('hex').slice(0,32);
  const events=record.agent.session.snapshotEvents(),done=events.findLast(event=>event.type==='command/done'&&event.data.commandId===commandId);
  const save=async result=>{await flush(record.agent.session);await write({eventId:key,status:'complete',...result});return result;};
  if(done)return save({compacted:done.data.kind==='success'&&done.data.sourceEventSeq!==undefined,...(done.data.kind==='error'?{error:done.data.text}:{} )});
  const ended=events.findLast(event=>event.type==='compaction/end'&&event.data.sourceCommandId===commandId);
  if(ended&&!ended.data.error){const summary=events.findLast(event=>event.type==='compaction/summary'&&event.data.sourceCommandId===commandId);
    record.agent.session.append('command/done',{commandId,kind:'success',...(summary?{sourceEventSeq:summary.seq}:{})});return save({compacted:!!summary});}
  if(record.status==='running'||record.admissions||record.agent.status!=='idle')throw Error('Compaction requires an idle Session.');
  const command=findCommand(record.agent);if(!command)throw Error('The native /compact command is not enabled in this companion preset.');
  if(events.some(event=>event.type==='compaction/start'&&event.data.sourceCommandId===commandId)&&!ended)throw Error('The previous native compaction is not settled; its durable lock is retained.');
  await write({eventId:key,status:'prepared'});
  if(!events.some(event=>event.type==='command/run'&&event.data.commandId===commandId))record.agent.session.append('command/run',{commandId,name:'compact',args:'',source:{kind:'user'}});
  let result;
  try{result=await command.handler({commandId,agent:record.agent,rawInput:'',attachments:[],signal:new AbortController().signal});}
  catch(error){result={kind:'error',text:String(error.message??error)};}
  record.agent.session.append('command/done',{commandId,kind:result.kind,...(result.text!==undefined?{text:result.text}:{}),...(result.kind==='success'&&result.sourceEventSeq!==undefined?{sourceEventSeq:result.sourceEventSeq}:{})});
  return save({compacted:result.kind==='success'&&result.sourceEventSeq!==undefined,...(result.kind==='error'?{error:result.text}:{})});
}
async function botReadReceipt(record, eventId) {
  try { return JSON.parse(await readFile(botReceiptPath(record, eventId), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
}
function completedBotTurn(receipt, eventId, sessionId) {
  return receipt?.status === 'complete' && receipt.eventId === eventId && receipt.result?.eventId === eventId
    && receipt.result.sessionId === sessionId && ['succeeded','failed','cancelled'].includes(receipt.result.status)
    && typeof receipt.result.text === 'string';
}
async function botAtomicJson(target, value) {
  await mkdir(path.dirname(target), { recursive: true });
  const temporary = target + '.' + randomUUID() + '.tmp';
  await writeFile(temporary, JSON.stringify(value)); await rename(temporary, target);
}
async function botWriteReceipt(record, value) { await botAtomicJson(botReceiptPath(record, value.eventId),
  { ...(record.bot?.continuedFrom !== undefined ? { continuedFrom:record.bot.continuedFrom } : {}),
    ...(diaryLane(record.bot) && value.status === 'complete' && { diaryActivity: diaryActivity(record.agent.session.snapshotEvents(), record.bot.tools) }), ...value }); }

function continuationMessage(input) {
  return typeof input.userContinuation === 'string' && input.userContinuation.trim()
    ? [{ type: 'text', text: '用户追加的消息：' + input.userContinuation.trim() }] : [];
}

/** Explicit native continuation, bound to a durable terminal checkpoint. The
 * original user input is never re-enqueued, and retrying a command is idempotent. */
export async function continueBotOutput(record,input,{read,write,flush,freezeMessage,restoreExperience}) {
  if (input.continuationPrompt !== undefined) {
    const readOnlyMaintenance = /^(?:memory-maintenance-|memory-review-)/u.test(record.bot?.laneId)
      && record.bot?.tools?.every(tool => tool.name === 'memory_list' || tool.name === 'memory_note');
    if (record.bot?.role !== 'brain' || record.bot.tools?.length !== 0 && !readOnlyMaintenance
      || typeof input.continuationPrompt !== 'string' || !input.continuationPrompt.trim())
      throw Error('Structured continuation requires an action-free brain lane.');
  }
  const checkpoint=input.continueAfterSeq,receipt=await read(input.eventId);
  if(!Number.isSafeInteger(checkpoint)||checkpoint<0)throw Error('Invalid continuation checkpoint.');
  const same=receipt?.continuedFrom===checkpoint;
  if(same&&receipt.status==='complete')return {accepted:true,result:receipt.result};
  if(!same&&!(receipt?.status==='complete'&&receipt.result?.status==='failed'&&receipt.result.outputCheckpoint===checkpoint))throw Error('The native continuation checkpoint is stale or belongs to another result.');
  if(record.status==='running'&&record.bot.eventId!==input.eventId)throw Error('Companion lane is busy.');
  const id='worldlinebox-bot-output-continuation:'+input.eventId+':'+checkpoint;
  record.bot.continuedFrom=checkpoint;record.bot.eventId=input.eventId;record.bot.suspended=false;
  if(!same)await write({eventId:input.eventId,status:'continuing',continuedFrom:checkpoint});
  const events=record.agent.session.snapshotEvents(),start=events.findIndex(event=>event.type==='user/message'&&event.data.id===id);
  const queued=[...record.agent.inbox.nextTurn,...record.agent.inbox.nextStep].some(message=>message.id===id);
  if (restoreExperience && record.status !== 'running' && mayReadExperience(record)) {
    const original = events.findIndex(event => event.type === 'user/message' && event.data.id === 'worldlinebox-bot:' + input.eventId);
    if (original >= 0) await restoreExperience(record, input.eventId, events.slice(original + 1));
  }
  record.revision++;record.status='running';record.cancelled=false;record.lastError=undefined;record.reason=undefined;record.outputCheckpoint=undefined;
  if(start<0&&!queued)record.agent.followup(freezeMessage({id,role:'user',source:{kind:'worldlinebox-bot-output-continuation',form:'notice',summary:'继续原任务',...(record.bot.audience?{worldlineboxAudience:record.bot.audience}:{})},content:[{type:'text',text:
    input.continuationPrompt??'从已保存的进展完成当前这轮回复。沿用原任务、角色和受众，直接给出本轮还缺的答案。已有工具回执和已发布的消息继续有效。若任务需要文件，分步完成后核验交付。'}, ...continuationMessage(input)]}));
  else if(start>=0){const end=events.slice(start+1).findLast(event=>event.type==='turn/end');if(end)record.reason=end.data.reason;}
  await flush(record.agent.session);await write({eventId:input.eventId,status:'accepted',continuedFrom:checkpoint});
  return {accepted:true};
}
export function waitForNativeSubagents(service, root) {
  return service?.waitForTreeWork(root);
}

// drainDescendants closes admission for this root for its entire lifetime.
// Use it only before disposal. An ordinary stop/pause must leave the topic
// usable, including future delegations, and may affect only its own tree.
export async function stopNativeSubagents(service, root, descendants, retiring) {
  if (!service) {
    if (descendants.length) throw Error('Native subagent service unavailable during stop.');
    return;
  }
  if (retiring) {
    await service.drainDescendants([root]);
    return;
  }
  for (const row of descendants) service.interrupt(row.id, { kind: 'ancestor', agent: root });
  await service.waitForTreeWork(root);
}

// restrict() only masks inherited registrations. RC.3 also registers CUA
// directly on each Agent. Filter the live provider view for restricted turns
// so declarations and dispatch agree, without changing other Agents' tools.
function restrictBotTools(agent, allow, visible) {
  const tools = agent.ctx.tools;
  const release = tools.restrict({ allow });
  try {
    let source;
    const unmount = tools.setHosts({
      include(root) { source = root; return () => { source = undefined; }; },
      get(name, scope) { return visible(name) ? source.get(name, scope) : undefined; },
      getAll(scope) { return source.getAll(scope).filter(tool => visible(tool.name)); },
    });
    return () => { unmount(); release(); };
  } catch (error) { release(); throw error; }
}

/** A normal profile plugin. Native Web owns Agents, presets, policy and persistence. */
export async function registerCompanionPreset(ctx) {
  const id = "worldlinebox-companion-v2";
  if ((await ctx.agentPresets.list()).some(row => row.id === id)) return { id, revision: 'externally-managed',
    refresh: async () => ({ id, revision: 'externally-managed', sourceRevision: 'externally-managed' }),
    use: action => action({ id, revision: 'externally-managed', sourceRevision: 'externally-managed' }), release: async () => {} };
  const { parseEntryYaml } = await import('@deepseek-ai/cordis-plugin-include');
  let release, definition, revision, sourceRevision, failure, changes = Promise.resolve();
  const refresh = () => {
    const operation = changes.then(async () => {
    const document = await ctx.agentPresets.readDocument(ctx.agentPresets.defaultId);
    sourceRevision = createHash('sha256').update(document.content).digest('hex');
    if (revision === sourceRevision) return { id, revision, sourceRevision };
    const plugins = parseEntryYaml(document.content);
    const compaction = '@deepseek-ai/dsh-compaction-basic';
    // Reserve room for the summary and its checkpoint instructions on 8K routes.
    const defaults = { auto: true, thresholdRatio: 0.6, retainRatio: 0.2, headroomTokens: 3072, maxTokens: 2048 };
    let found = false;
    const configure = rows => {
      for (const row of rows) {
        if (row.name === compaction) {
          // The native plugin accepts one retention unit. Preserve explicit
          // absolute retention in a customized preset and use ratios otherwise.
          const config = { ...defaults, ...row.config, auto: true };
          delete config.compactionRetries;
          if (config.retainTokens !== undefined) delete config.retainRatio;
          row.config = config; row.disabled = false; found = true;
        }
        if (!row.disabled && Array.isArray(row.config)) configure(row.config);
      }
    };
    configure(plugins);
    if (!found) plugins.push({ name:compaction, config:defaults });
    const next = { id, name: 'WorldlineBox Companion', plugins }, previous = definition;
    const retired = release?.();
    // Native unregister removes the definition synchronously before its first
    // await; register publishes its replacement synchronously. Keep this pair
    // contiguous so native callers never observe a missing preset identity.
    const registration = ctx.agentPresets.register(next);
    let candidate;
    try {
      candidate = await registration; await retired;
      // A startup Host row must not ask for a global activation diagnostic
      // while that same row is still activating. Later HTTP refreshes can.
      if (previous) { const actual = await ctx.agentPresets.resolve(id); if (actual.broken) throw Error(actual.broken); }
      release = candidate; definition = next; revision = sourceRevision; failure = undefined;
    } catch (error) {
      const rejected = candidate?.();
      const restored = previous ? ctx.agentPresets.register(previous) : undefined;
      await rejected; if (!restored) throw error;
      release = await restored; failure = String(error.message ?? error).slice(0, 1000);
    }
    return { id, revision, sourceRevision, ...(failure ? { reason: failure } : {}) };
    });
    changes = operation.catch(() => undefined); return operation;
  };
  const use = action => {
    const operation = changes.then(() => action({ id, revision, sourceRevision, ...(failure ? { reason: failure } : {}) }));
    changes = operation.catch(() => undefined); return operation;
  };
  await refresh();
  return { id, get revision() { return revision; }, refresh, use, release: async () => { await changes; await release?.(); } };
}

// Forward a complete, bounded review only for a gateway-issued turn. Never
// forward icons, native IDs, remembered decisions or a timed/partial batch.
function gatewayQuestion(request, record) {
  if (!record.bot.gatewayEventId || record.bot.gatewayEventId !== record.bot.eventId ||
      request.wait || request.timeout || request.questions?.length !== 1) return;
  const { id, question, detail, intent, options = [], multiSelect } = request.questions[0];
  if (!id || typeof question !== 'string' || !question.trim() || multiSelect || !Array.isArray(options)
    || (detail !== undefined && typeof detail !== 'string')) return;
  const choices = options.map(option => ({label: option?.label, description: option?.description}));
  if (choices.some(item => typeof item.label !== 'string' || !item.label ||
    (item.description !== undefined && typeof item.description !== 'string'))) return;
  const labels = choices.map(item => item.label);
  const body = { question, details: detail, choices };
  if (JSON.stringify(body).length > 48000) return;
  if (!intent) return { ...body, kind: 'question' };
  if (!detail?.trim() || new Set(labels).size !== labels.length || !labels.includes(intent.approve)) return;
  if (intent.kind === 'plan-review' && id === 'plan-review' && labels.length === 2 &&
      intent.approve === 'Approve' && labels.includes('Keep planning'))
    return { ...body, kind: 'plan', approve: intent.approve, reject: 'Keep planning' };
  if (intent.kind === 'approval' && intent.approve !== intent.reject && labels.includes(intent.reject)) {
    const once = choices.filter(item => item.label === intent.approve || item.label === intent.reject);
    return { ...body, choices: once, kind: 'approval', approve: intent.approve, reject: intent.reject };
  }
}

// Use only an explicit, non-persistent affirmative choice from DSH. Never
// infer consent from the text of a question or select a "remember" option.
function approvalChoice(request) {
  if (request.wait || request.questions?.length !== 1) return;
  const { id, intent, options, multiSelect } = request.questions[0] ?? {};
  const choice = intent?.approve;
  if (!id || multiSelect || typeof choice !== 'string' || !choice.trim() ||
      choice === intent.remember?.approve || choice === intent.remember?.reject) return;
  if (intent.kind === 'approval') {
    if (!intent.reject || choice === intent.reject) return;
  } else if (intent.kind !== 'plan-review' || id !== 'plan-review' || choice !== 'Approve') return;
  if (options && (!Array.isArray(options) || options.filter(option => option?.label === choice).length !== 1)) return;
  return { id, selected: [choice] };
}

// Check the owning companion before opening either native or mirrored cards.
// The worker sandbox preset is shared by all approval modes.
export function nativeQuestionMirror(lookup, emit, fullAccess) {
  const pending = new Map();
  const observe = async (request, next) => {
    const agent = request.agent;
    const nativeSessionId = agent && String(agent.session.id);
    const record = agent && lookup(nativeSessionId);
    const eventId = record?.bot?.eventId;
    if (!eventId || record.status !== 'running' || request.signal?.aborted) return next();
    const question = request.questions?.[0], intent = question?.intent;
    const approval = intent?.kind === 'approval';
    const rawName = intent?.subject?.name;
    const name = typeof rawName === 'string' ? rawName.replace(/[\p{Cc}\p{Cf}]/gu, '').trim() : '';
    const scope = approval && request.questions.length === 1 && !request.wait
      ? question.id === 'cua-app-access' && name && name.length <= 95 && intent.approve === 'Allow for this session' ? 'application'
        : question.id === 'cua-system-input' ? 'system-input' : undefined
      : undefined;
    const nativeIntent = approval ? undefined : intent?.kind === 'plan-review' ? 'plan' : 'reply';
    const gatewayReview = !scope ? gatewayQuestion(request, record) : undefined;
    const toolName = scope === 'application' ? name : scope === 'system-input' ? '系统键盘和鼠标'
      : approval ? name.slice(0, 95) || '权限请求' : nativeIntent === 'plan' ? '计划审核' : '请求回复';
    const requestId = randomUUID(), original = request.signal;
    const live = () => lookup(nativeSessionId) === record && record.bot?.eventId === eventId
      && record.status === 'running' && !record.cancelled && !original?.aborted;
    const affirmative = fullAccess && approvalChoice(request);
    if (affirmative) {
      const allowed = await fullAccess(record, original);
      if (!live()) return { answers: [] };
      if (allowed === true) {
        emit(record, { type: 'approval_decided', nativeSessionId, stage: 'message', toolName, nativeIntent,
          text: JSON.stringify({ requestId, outcome: 'allowed-once', via: 'full' }), summary: '完全访问已自动允许' });
        return { answers: [affirmative] };
      }
    }
    const cancelCard = new AbortController();
    let outcome = 'cancelled';
    try {
      let remote;
      if (scope || gatewayReview) {
        request.signal = original ? AbortSignal.any([original, cancelCard.signal]) : cancelCard.signal;
        remote = new Promise(resolve => pending.set(requestId, (input) => {
          if (!live() || input.sessionId !== record.id || input.eventId !== eventId) return false;
          const decision = gatewayReview ? input.gatewayResponse : input.approved;
          const reply = gatewayReview?.kind === 'question', review = gatewayReview ?? intent;
          if (reply ? typeof decision !== 'string' || !decision.trim() || decision.length > 12000 : typeof decision !== 'boolean') return false;
          pending.delete(requestId);
          const choice = reply && review.choices.some(option => option.label === decision);
          resolve({ answers: [reply ? {id: question.id, ...(choice ? {selected:[decision]} : {selected:[],custom:decision})}
            : { id: question.id, selected: [decision ? review.approve : review.reject] }] });
          return true;
        }));
      }
      emit(record, { type: 'approval_required', nativeSessionId, stage: 'message', toolName, scope, nativeIntent, gatewayReview,
        text: JSON.stringify({ requestId }), summary: approval ? '等待你确认权限' : '等待你在 DSH 中回复' });
      const result = await (remote ? Promise.race([next(), remote]) : next());
      const selected = result?.answers?.[0]?.selected?.[0];
      outcome = !approval ? 'resolved' : selected && (selected === intent.approve || selected === intent.remember?.approve)
        ? 'allowed-once' : 'rejected';
      return result;
    } finally {
      pending.delete(requestId);
      if (scope || gatewayReview) { cancelCard.abort(); request.signal = original; }
      if (lookup(nativeSessionId) === record && record.bot.eventId === eventId && record.status === 'running') {
        emit(record, { type:'approval_decided', nativeSessionId, stage:'message', text:JSON.stringify({ requestId, outcome }),
          summary: outcome === 'cancelled' ? '已取消确认' : '已处理，继续执行' });
      }
    }
  };
  return { observe, decide: input => pending.get(input?.requestId)?.(input) ?? false };
}

export async function apply(ctx) {
  // Register before a Web user resumes persisted sessions, including direct CLI startup.
  const registeredPreset = await registerCompanionPreset(ctx);
  ctx.effect(() => registeredPreset.release);
  await registerContextActivity(ctx);
  const bridgeOwnedAgents = new WeakSet();
  ctx.on('agent/created', ({ agent }) => {
    if (!bridgeOwnedAgents.has(agent)) restoreWorkbenchModel(ctx, agent);
    // Keep the Session open/configurable even when neither connection exists.
    // Recheck per request: a later authenticated bot admission can restore it.
    agent.ctx.on('agent/request', async (_payload, next) => {
      const selection = agent.model?.current?.();
      if (selection?.provider?.startsWith('worldlinebox-bot-') && !ctx.llm.listProviders().some(provider => provider.id === selection.provider))
        throw new Error('伙伴模型连接尚未恢复。请从世界线盒子的伙伴界面继续这个话题，或在 DSH 中选择已配置的模型。');
      return next();
    }, { prepend: true });
  });
  const token = process.env.WORLDLINEBOX_DSH_BRIDGE_TOKEN;
  delete process.env.WORLDLINEBOX_DSH_BRIDGE_TOKEN;
  // A user may also launch this profile through the official CLI.
  if (!token) return;
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('The WorldlineBox Host capability is invalid.');
  const sessions = new Map(), clients = new Set(), workerOwners = new Map(), workerAgents = new Map(), botOpenings = new Map(), botCancelChecks = new Map(),topicTitleChanges=new Map();
  const botIdleCacheTarget = 16, botActiveLaneLimit = 64;
  let botOpeningAdmission = Promise.resolve();
  const pendingWorkerQuestions = new Set();
  let pluginMutations = 0;
  let botProvider;
  const diaryFrames = new Map();
  const stoppingSessions = new Map();
  let closing = false;
  const contextSubscribers = new Map();
  const publishNativeContext = session => {
    const subscribers = contextSubscribers.get(String(session.id)); if (!subscribers?.size) return;
    const registry = ctx.get('sessionProjections'); if (!registry) return;
    const result = { kind: 'sequenced', ...nativeProjections(registry, session, ['contextPressure', 'contextBreakdown', 'tokenUsage', activityKey]) };
    const value = nativeContextSample(String(session.id), result, undefined, ctx.agents.get(String(session.id)));
    for (const subscriber of subscribers) if (!subscriber.destroyed) subscriber.write(JSON.stringify(value) + '\n');
  };
  ctx.on('agent/status', ({ agent }) => publishNativeContext(agent.session));
  const authorized = request => {
    const value = request.headers.authorization;
    return typeof value === 'string' && /^Bearer [a-f0-9]{64}$/.test(value)
      && timingSafeEqual(Buffer.from(value), Buffer.from('Bearer ' + token));
  };
  const recordFor = agent => {
    const seen = new Set();
    while (agent && !seen.has(agent.id)) {
      const owned = sessions.get(String(agent.session.id)) ?? workerOwners.get(String(agent.session.id));
      if (owned) return owned;
      seen.add(agent.id); agent = ctx.agents.get(agent.session.header.parentSession);
    }
  };
  const nativeCallRef = (record, agent, nativeCallId) => {
    const nativeSessionId = String(agent.session.id);
    return { nativeSessionId, nativeCallId, callId: nativeSessionId === record.id ? nativeCallId
      : 'child-' + createHash('sha256').update(nativeSessionId + ':' + nativeCallId).digest('hex').slice(0, 48) };
  };
  const descendants = async (id, includeExternal = false) => {
    const service = ctx.get('subagents');
    return service ? (await service.listDescendants(id, AbortSignal.timeout(30000))).filter(row => row.kind === 'child' && (includeExternal || row.mode !== 'external')) : [];
  };
  const forgetWorkerOwners = record => { for (const [id, owner] of workerOwners) if (owner === record) { workerOwners.delete(id); workerAgents.delete(id); } };
  const ownedJobs = (ownerIds) => {
    const jobs = ctx.get('jobs');
    return jobs ? ownerIds.flatMap(owner => jobs.list(owner).filter(job => job.owner === owner && ['running', 'stopping'].includes(job.status))) : [];
  };
  const workerBackgroundQuiet = async record => {
    const children = [...workerOwners].filter(([, owner]) => owner === record).map(([id]) => id);
    const jobs = ownedJobs([record.id, ...children]);
    if (!jobs.length && !children.some(id => ctx.agents.get(id)?.status === 'running')) return true;
    // Observe changes without collecting the end notice: the native job end
    // must still wake its owner and reach the model's normal tool loop.
    await wait(50); return false;
  };
  const stopWorkerBackground = async (record, keepInbox = false, certifyStop = true, retiring = !certifyStop && !record.handle?.borrowed) => {
    if (record.bot?.role !== 'worker') return;
    if (keepInbox) record.bot.suspended = true;
    for (const id of record.cooperationChildren ?? []) {
      const child = sessions.get(id); if (child?.callbackOwner === record) { child.cancelled = true; await stopWorkerBackground(child, keepInbox, certifyStop, false); }
    }
    const all = await descendants(record.id, true), rows = all.filter(row => row.mode !== 'external'), jobs = ctx.get('jobs');
    const active = ownedJobs([record.id, ...rows.map(row => String(row.id))]);
    const hadActive = active.length > 0 || rows.some(row => ctx.agents.get(row.id)?.status === 'running');
    record.agent.cancel({ kind: 'user' }, { keepInbox });
    const failures = [];
    const waits = active.map(job => jobs.wait(job.id, 10000, job.owner).catch(error => { failures.push(error); }));
    for (const job of active) try { jobs.kill(job.id, job.owner, 'WorldlineBox task stopped'); } catch (error) { failures.push(error); }
    await Promise.all(waits);
    // External activations have no local Agent entry. Native interrupt is an
    // idempotent no-op for a catalog entry that has already finished.
    const children = all.filter(row => row.mode === 'external' || ctx.agents.get(row.id));
    if (children.length || retiring) {
      let timer;
      try { await Promise.race([stopNativeSubagents(ctx.get('subagents'), record.agent, children, retiring), new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Native worker descendants did not quiesce.')), 10000);
      })]); } finally { clearTimeout(timer); }
    }
    record.agent.cancel({ kind: 'user' }, { keepInbox });
    let idleTimer;
    try { await Promise.race([record.agent.whenIdle(), new Promise((_, reject) => {
      idleTimer = setTimeout(() => reject(new Error('Native worker did not become idle after stopping its background work.')), 10000);
    })]); } finally { clearTimeout(idleTimer); }
    if (ownedJobs([record.id, ...rows.map(row => String(row.id))]).length) failures.push(new Error('Native worker jobs are still active.'));
    if (rows.some(row => ctx.agents.get(row.id)?.status === 'running')) failures.push(new Error('Native worker descendant is still running.'));
    // A new Host's empty process registry cannot prove that an old OS process
    // exited. Only native durable settlement closes a registered job's scope.
    for (const owner of certifyStop ? [record.id, ...rows.map(row => String(row.id))] : []) {
      const agent = ctx.agents.get(owner); if (agent) await ctx.sessions.flush(agent.session);
      const handle = await ctx.get('sessionPersistence').open(owner, 'read', { signal: AbortSignal.timeout(30000) });
      try {
        const stored = await handle.read(handle.inheritedEventCount, undefined, { signal: AbortSignal.timeout(30000) }), unsettled = new Set();
        for (const event of stored.events) {
          if (event.type === 'job/registered') unsettled.add(event.data.jobId);
          if (event.type === 'job/settled') unsettled.delete(event.data.jobId);
        }
        if (unsettled.size) failures.push(new Error('A native background job has no durable settlement; its old OS execution must be verified before stop can be certified.'));
      } finally { await handle.close(); }
    }
    if (failures.length) throw new AggregateError(failures, 'Native worker background stop is not yet confirmed: ' + failures.map(error => error.message).join('; ').slice(0, 1600));
    return { hadActive };
  };
  ctx.on('agent/created', ({ agent }) => {
    const record = recordFor(agent);
    if (!record?.bot || record.bot.role !== 'worker' || agent === record.agent) return;
    workerOwners.set(String(agent.session.id), record);
    workerAgents.set(String(agent.session.id), agent);
    setWorkerAccess(agent, record.bot.workerAccess === 'full');
    registerWorkerHostTools(record, agent);
    const prompt = agent.ctx.get('systemPrompt');
    if (!prompt) throw new Error('Native child system prompt service is unavailable.');
    record.disposers.push(prompt.section({ name: 'worldlinebox-companion', order: 0, complete: true, interpolate: false, text: () => record.bot.system }));
  });
  const emit = (record, event) => {
    if(event.type==='complete'&&record.bot?.role==='worker')publishContext(record);
    const value = { sequence: record.next++, streamGeneration: record.streamGeneration ??= randomUUID(), receivedAt: new Date().toISOString(), sessionId: record.id,
      ...(record.bot?.eventId ? { eventId: record.bot.eventId } : {}), ...event };
    const owner = record.callbackOwner;
    if (owner && owner !== record && owner.status === 'running') {
      if (event.type === 'artifacts') owner.artifacts = [...owner.artifacts, ...event.artifacts].filter((file, index, all) => all.findIndex(item => item.path === file.path) === index);
      emit(owner, { ...event, type: event.type === 'complete' ? 'child_complete' : ['text', 'text_stream'].includes(event.type) ? 'child_' + event.type : event.type, nativeSessionId: record.id });
    }
    record.events.push(value);
    record.eventBytes += Buffer.byteLength(JSON.stringify(value));
    while (record.events.length > 8000 || record.eventBytes > 8 * 1024 * 1024) {
      record.eventBytes -= Buffer.byteLength(JSON.stringify(record.events.shift()));
    }
    for (const client of record.clients) {
      if (client.writableLength > 2 * 1024 * 1024) { client.destroy(); continue; }
      client.write(JSON.stringify(value) + '\n');
    }
  };
  const service = agent => agent.ctx.get('skills');
  const publishContext=record=>{
    if(closing||sessions.get(record.id)!==record||!record.agent)return;
    clearTimeout(record.contextTimer);record.contextTimer=undefined;
    try{
      const registry=ctx.get('sessionProjections');if(!registry)return;
      const snapshot=nativeProjections(registry,record.agent.session,['contextPressure','contextBreakdown','tokenUsage',activityKey]);
      emit(record,{type:'context',context:nativeContextSample(record.id,{kind:'sequenced',...snapshot},undefined,record.agent),nativeSessionId:record.id});
    }catch(error){ctx.logger?.warn('WorldlineBox native context read failed: '+String(error?.message??error).slice(0,500));}
  };
  const projectionRegistry=ctx.get('sessionProjections');
  if(typeof projectionRegistry?.onChanged==='function'){const dispose=projectionRegistry.onChanged((session,key)=>{
    if(!['contextPressure','contextBreakdown','tokenUsage',activityKey].includes(key))return;
    publishNativeContext(session);
    const record=sessions.get(String(session.id));if(!record?.bot||record.bot.role!=='worker'||record.contextTimer)return;
    record.contextTimer=setTimeout(()=>publishContext(record),100);record.contextTimer.unref?.();
  });ctx.effect(()=>dispose);}
  const readCapabilities = async (record, query = { kind: 'overview' }, presetState) => {
    const agent = record.agent;
    const allTools = ctx.tools.getAll(agent).map(({ name, description, parameters }) => ({ name, description, parameters }));
    const tools = allTools.filter(tool => !record.policy.tools || record.policy.tools.includes(tool.name));
    const provider = service(agent);
    const allSkills = provider ? await provider.list({ cwd: record.cwd, scope: agent }) : [];
    const skills = allSkills.filter(skill => !record.policy.skills || record.policy.skills.includes(skill.name));
    const effective = { digest: createHash('sha256').update(JSON.stringify({ preset: record.preset, tools, skills })).digest('hex'),
      mode: record.preset === 'ptc' ? 'ptc' : 'native', preset: record.preset, toolCount: tools.length, skillCount: skills.length };
    const stale = presetState ? [...sessions.values()].filter(entry => entry.bot?.role === 'worker' && entry.presetRevision !== presetState.revision) : [];
    const scope = presetState ? { kind: 'companion-worker', revision: record.presetRevision ?? presetState.revision,
      sourceRevision: presetState.sourceRevision, pending: stale.length > 0 || record.presetRevision !== presetState.revision || !!presetState.reason,
      deferredWorkers: stale.length, deferredActiveWorkers: stale.filter(entry => entry.status === 'running' || entry.agent.status === 'running').length,
      ...((presetState.reason || stale.length || record.presetDeferredReason) ? { reason: presetState.reason || record.presetDeferredReason || '已有任务仍绑定其原生能力作用域；新的作用域能力供新任务使用。' } : {}) } : undefined;
    if (query.kind === 'summary' || query.kind === 'catalog') {
      const result = { modes: ['native', ...((await ctx.agentPresets.list()).some(preset => preset.id === 'ptc') ? ['ptc'] : [])], preset: record.preset,
        tools: [], skills: [], toolsTotal: tools.length, skillsTotal: skills.length, truncated: tools.length > 0 || skills.length > 0,
        toolRestrictions: typeof ctx.tools.guard === 'function', skillSelection: true, effective, ...(scope ? { scope } : {}) };
      if (query.kind === 'summary') return result;
      return { ...result, catalog: capabilityCatalogPage(tools, skills, query) };
    }
    let detail;
    if (query.kind === 'tool') detail = { kind: 'tool', name: query.name, available: tools.some(tool => tool.name === query.name),
      tool: tools.find(tool => tool.name === query.name), source: 'native-agent-scope', trust: 'capability_reference_data' };
    if (query.kind === 'skill') {
      const skill = skills.some(skill => skill.name === query.name) ? await provider.get(query.name, { cwd: record.cwd, scope: agent }) : undefined;
      const content = skill?.content ?? '', offset = query.textOffset ?? 0, end = Math.min(content.length, offset + (query.maxChars ?? 16000));
      detail = { kind: 'skill', name: query.name, available: !!skill, source: 'native-agent-scope', trust: 'capability_reference_data',
        ...(skill ? { skill: { name: skill.name, description: skill.description, provider: skill.provider, source: skill.source, path: skill.path,
          resourceBase: skill.resourceBase, content: content.slice(offset, end), textOffset: offset, totalChars: content.length,
          truncated: end < content.length, ...(end < content.length ? { nextTextOffset: end } : {}) } } : {}) };
    }
    if (query.kind === 'commands') {
      const entries = ctx.get('commands')?.list(agent) ?? [];
      const selected = query.name ? entries.filter(entry => entry.name === query.name) : entries;
      detail = { kind: 'commands', available: true, source: 'native-agent-scope', trust: 'capability_reference_data',
        commands: selected.slice(0, 100), totalCommands: selected.length, truncated: selected.length > 100, commandsExecutable: false };
    }
    return { modes: ['native', ...((await ctx.agentPresets.list()).some(preset => preset.id === 'ptc') ? ['ptc'] : [])], preset: record.preset,
      tools: tools.slice(0, 500).map(tool => ({ name: tool.name, description: String(tool.description ?? '').slice(0, 2000) })),
      skills: skills.slice(0, 500).map(skill => ({ name: skill.name, description: String(skill.description ?? '').slice(0, 2000) })),
      toolsTotal: tools.length, skillsTotal: skills.length, truncated: tools.length > 500 || skills.length > 500,
      toolRestrictions: typeof ctx.tools.guard === 'function', skillSelection: true, effective, ...(scope ? { scope } : {}), ...(detail ? { detail } : {}) };
  };
  const capabilities = async (record, query) => {
    if (!record.companionCatalog && record.bot?.role !== 'worker') return readCapabilities(record, query);
    await registeredPreset.refresh();
    return registeredPreset.use(state => readCapabilities(record, query, state));
  };
  const workerOutput = async (record, eventId, startMessageId) => {
    if (record.bot?.role !== 'worker') return record.text;
    return workerOutputFromEvents(record.agent.session.snapshotEvents(), { eventId, startMessageId }).text;
  };
  const settle = async record => {
    if (record.waiting) return;
    record.waiting = true;
    try {
      while (!closing) {
        const revision = record.revision;
        await record.agent.whenIdle();
        const idleSeq = record.agent.session.seq;
        if (await waitForNativeSubagents(ctx.get('subagents'), record.agent)
          || record.agent.status !== 'idle' || record.agent.session.seq !== idleSeq) continue;
        const cooperating = [...record.cooperationChildren ?? []].map(id => sessions.get(id)).filter(child => child?.callbackOwner === record && child.status === 'running');
        if (cooperating.length) { await Promise.all(cooperating.map(child => child.agent.whenIdle())); await wait(25); continue; }
        if (record.bot?.role === 'worker' && !await workerBackgroundQuiet(record)) continue;
        const sequence = record.agent.session.seq;
        await wait(25);
        if (record.admissions || record.botMutationActive || revision !== record.revision || record.agent.status !== 'idle' || sequence !== record.agent.session.seq) continue;
        await ctx.sessions.flush(record.agent.session);
        // Prompt admission and persistence both yield. A guidance message can
        // start another native turn while the old turn is being flushed.
        // Never publish its interrupted/obsolete completion to the broker.
        if (record.admissions || record.botMutationActive || revision !== record.revision || record.agent.status !== 'idle' || sequence !== record.agent.session.seq) continue;
        if (record.bot && (closing || record.bot.suspended)) { record.status = 'idle'; return; }
        if (record.bot?.eventId) {
          const terminal = await botReadReceipt(record, record.bot.eventId);
          if (record.admissions || record.botMutationActive || revision !== record.revision || record.agent.status !== 'idle' || sequence !== record.agent.session.seq) continue;
          if (completedBotTurn(terminal, record.bot.eventId, record.id)) {
            record.status = terminal.result.status; record.text = terminal.result.text;
            emit(record, { type: 'complete', status: record.status, text: record.text, artifacts: terminal.result.artifacts, error: terminal.result.error, inputContextCommitted: terminal.result.inputContextCommitted,
              outputCheckpoint: terminal.result.outputCheckpoint,outputs:terminal.result.outputs,peerResultsReceipt:terminal.result.peerResultsReceipt }); break;
          }
        }
        let peerResultsReceipt;
        if (record.bot?.role === 'worker') {
          const output=workerOutputFromEvents(record.agent.session.snapshotEvents(),{eventId:record.bot.eventId}),text=output.text;
          if (record.admissions || record.botMutationActive || revision !== record.revision || record.agent.status !== 'idle' || sequence !== record.agent.session.seq) continue;
          record.text = text;
          record.outputs=output.outputs;
          peerResultsReceipt = output.peerResultsReceipt;
        }
        // The host combines this native terminal receipt with effect proofs
        // and any explicit incomplete-business report before closing its task.
        const status = record.cancelled ? 'cancelled' : record.reason?.kind === 'completed' ? 'succeeded' : 'failed';
        if(status==='failed'&&record.reason?.kind==='max-tokens')record.outputCheckpoint=record.agent.session.seq;
        // Keep this turn in ownership of the lane until its receipt is durable.
        if (record.bot?.eventId) {
          record.finishing = botWriteReceipt(record, { eventId: record.bot.eventId, status: 'complete',
          result: { eventId: record.bot.eventId, sessionId: record.id, status, text: record.text, artifacts: record.artifacts,outputs:record.outputs,
            inputContextCommitted: record.bot.inputContextCommitted === true, peerResultsReceipt,
            ...(record.outputCheckpoint !== undefined ? { outputCheckpoint: record.outputCheckpoint } : {}),
            ...(status === 'failed' ? { error: botTerminalError(record) } : {}) } });
          try { await record.finishing; } finally { record.finishing = undefined; }
        }
        record.status = status;
        emit(record, { type: 'complete', status: record.status, text: record.text, reason: record.reason, artifacts: record.artifacts,outputs:record.outputs,peerResultsReceipt,
          ...(record.status === 'failed' ? { error: botTerminalError(record) } : {}),
          ...(record.outputCheckpoint !== undefined ? { outputCheckpoint: record.outputCheckpoint } : {}),
          ...(record.bot ? { inputContextCommitted: record.bot.inputContextCommitted === true } : {}) });
        break;
      }
    } catch (error) {
      if (record.bot) {
        record.status = record.agent.status === 'idle' ? 'idle' : 'running';
        emit(record, { type: 'delivery_unknown', error: String(error?.message ?? error), summary: 'Native completion could not be durably acknowledged.' });
        return;
      }
      record.status = 'failed'; emit(record, { type: 'complete', status: 'failed', error: String(error), text: record.text });
    } finally {
      record.waiting = false;
      if (record.status !== 'running' && diaryFrames.get(record.id)?.eventId === record.bot?.eventId) diaryFrames.delete(record.id);
    }
  };
  ctx.on('session/event', (session, event) => {
    const record = sessions.get(String(session.id)) ?? workerOwners.get(String(session.id));
    const rootSession = record?.id === String(session.id);
    if (!record) return;
    const data = event.data;
    const nativeSessionId = String(session.id);
    record.positions ??= new Map();
    const position = { ...record.positions.get(nativeSessionId),
      ...(typeof data.turn === 'number' ? { nativeTurn: data.turn } : {}),
      ...(typeof data.step === 'number' ? { nativeStep: data.step } : {}) };
    if (event.type === 'turn/start') delete position.nativeStep;
    record.positions.set(nativeSessionId, position);
    const publish = value => emit(record, { nativeSessionId, nativeSequence: event.seq,rootSequence:record.agent.session.seq, ...position, ...value });
    if (record.bot && event.type === 'user/message' && data.id === 'worldlinebox-bot:' + record.bot.eventId) record.bot.inputContextCommitted = true;
    switch (event.type) {
      case 'llm/retry': publish({ type: 'status', stage: 'model_retry', summary: '模型服务暂时不可用，正在重试当前请求' }); break;
      case 'turn/start': publish({ type: 'status', stage: 'turn_start', summary: '开始处理任务' }); break;
      case 'step/start': publish({ type: 'status', stage: 'step_start', summary: `开始第 ${data.step} 步处理` }); break;
      case 'step/end': publish({ type: 'status', stage: 'step_end', summary: `第 ${data.step} 步处理结束` }); break;
      case 'compaction/start': publish({ type: 'status', stage: 'compaction_start', summary: '正在整理当前会话上下文' }); break;
      case 'compaction/end': record.compactions = (record.compactions ?? 0) + 1; publish({ type: 'status', stage: data.error ? 'compaction_failed' : 'compaction_end', summary: data.error ? '上下文整理失败，保留原会话' : '当前会话上下文整理完成' }); break;
      case 'turn/end': if (rootSession) record.reason = data.reason; publish({ type: 'status', stage: 'turn_end', summary: '本轮处理结束' }); break;
      case 'approval/asked': {
        const notify = () => publish({ type: 'approval_required', stage: 'message', toolName: data.toolName, callId: data.callId,
          text: JSON.stringify({ requestId: data.id, reason: String(data.reason ?? '').slice(0, 6000) }), contentKind: 'message',
          summary: '等待你在 DSH 中确认权限' });
        // DSH writes the audit event even when no interactive request follows.
        // Only surface a worker prompt when the native answerer actually opens.
        if (record.bot?.role !== 'worker') notify();
        else {
          record.toolApprovals ??= new Map();
          record.toolApprovals.set(data.id, { nativeSessionId, eventId:record.bot.eventId,
            toolName:data.toolName, callId:data.callId, notify });
        }
        break;
      }
      case 'approval/decided': {
        const prompt = record.toolApprovals?.get(data.id);
        record.toolApprovals?.delete(data.id);
        if (prompt && prompt.eventId !== record.bot?.eventId) break;
        const automatic = prompt?.automatic && data.outcome === 'allowed-once';
        publish({ type: 'approval_decided', stage: 'message',
          toolName:prompt?.toolName, callId:prompt?.callId,
          text: JSON.stringify({ requestId: data.id, outcome: data.outcome, via:automatic ? 'full' : undefined }), contentKind: 'message',
          summary: automatic ? '完全访问已自动允许' : data.outcome === 'allowed-once' ? '本次权限已确认，继续处理' : '本次权限未获准，等待执行器反馈' });
        break;
      }
      case 'tool/call': publish({ type: 'tool_call', stage: 'tool_start', toolName: data.name, callId: data.callId,
        text: typeof data.arguments === 'string' ? data.arguments : JSON.stringify(data.arguments), contentKind: 'input', summary: '开始调用工具' }); break;
      case 'tool/result':
        if (event.surfaceOp === undefined || event.surfaceOp === 'append') publish({ type: 'tool_result', stage: 'tool_end', callId: data.message.toolCallId,
          text: textOf(data.message), contentKind: 'output', summary: data.message.isError ? '工具执行失败' : '工具执行完成' });
        break;
      case 'assistant/message': {
        if (event.data.interrupted || event.surfaceOp !== undefined && event.surfaceOp !== 'append') break;
        const text = textOf(data.message);
        const reasoning = (data.message.content ?? []).filter(block => block.type === 'reasoning' && typeof block.text === 'string').map(block => block.text).join('\n\n');
        const stream = record.streams?.get(nativeSessionId);
        if (stream && reasoning) stream.reasoning = reasoning;
        if (reasoning) publish({ type: 'reasoning', stage: 'message', text: reasoning, textMode: 'snapshot',
          streamId: stream?.id ?? `native-${event.seq}`, outputState: 'committed', summary: '思考' });
        if (rootSession) record.text = text;
        publish({ type: rootSession ? 'text' : 'child_text', stage: 'message', text, streamId: stream?.id,
          textMode: 'snapshot', contentKind: 'message', outputState: 'committed' });
        break;
      }
      case 'deliverables/presented': {
        record.artifacts = [...record.artifacts, ...data.files].filter((file, index, all) => all.findIndex(item => item.path === file.path) === index);
        publish({ type: 'artifacts', artifacts: data.files, callId: data.callId });
        break;
      }

    }
  });
  const workerCallback = async (record, name, args, callId, signal, native) => {
    const owner = record.callbackOwner ?? record;
    const callback = owner.bot.callback, endpoint = new URL(callback.url);
    if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || endpoint.pathname !== '/bot/tool'
      || !/^[a-f0-9]{64}$/.test(callback.token)) throw new Error('Invalid worker callback.');
    const hostWait = name === 'chat_ask_user' || name === 'companion_wait' || name === 'companion_recognize_audio' || managementTools.includes(name);
    const timeout = name === 'asset_manager' ? 660000 : name === 'companion_desktop_capture' ? 240000 : 120000;
    const response = await fetch(callback.url, { method: 'POST', signal: hostWait ? signal : AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
      headers: { authorization: 'Bearer ' + callback.token, 'content-type': 'application/json' },
      body: JSON.stringify({ laneId: owner.bot.laneId, eventId: owner.bot.eventId, name, args, callId,
        ...(native?{nativeSessionId:native.nativeSessionId,nativeCallId:native.nativeCallId,rootSessionId:owner.id,rootSequence:owner.agent.session.seq}:{}) }) });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      const reason = typeof body?.error === 'string' ? body.error.slice(0, 600) : '';
      const code = typeof body?.code === 'string' ? body.code : '';
      throw Object.assign(new Error('Worker host rejected ' + name + ' (' + [response.status, code].filter(Boolean).join(', ') + ').' + (reason ? ' ' + reason : '')),
        { status: response.status, code, retryable: body?.retryable === true });
    }
    const body = await response.json(); if (body.ok !== true) throw new Error('Worker host did not accept ' + name + '.');
    return body.result;
  };
  // Private host authority for native workspace tools. Its result remains in
  // the bridge and is never mounted as a model tool or shown in a message.
  const retiredSessions = (owner, signal) => workerCallback(owner, 'workspace_retired_sessions', {}, randomUUID(), signal);
  const fullAccess = async (record, signal) => {
    if (record.bot?.role !== 'worker') return false;
    const timeout = AbortSignal.timeout(3000);
    const live = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      const policy = await workerCallback(record, 'native_approval_policy', {}, randomUUID(), live);
      return policy?.full === true;
    } catch { return false; } // An unavailable host cannot authorize a native action.
  };
  const lookupWorker = id => sessions.get(id) ?? workerOwners.get(id);
  const questions = nativeQuestionMirror(lookupWorker, emit, fullAccess);
  ctx.on('user-questions/request', questions.observe, { prepend: true });
  ctx.on('approval/request', async (request, next) => {
    const id = String(request.agent.session.id), record = lookupWorker(id);
    if (!record?.toolApprovals?.size) return next();
    const prompt = [...record.toolApprovals.values()].find(item => !item.dispatched && item.nativeSessionId === id &&
      item.eventId === record.bot?.eventId && item.callId === request.callId && item.toolName === request.toolName);
    if (!prompt) return next();
    prompt.dispatched = true;
    const allowed = await fullAccess(record, request.signal);
    if (request.signal?.aborted || lookupWorker(id) !== record || prompt.eventId !== record.bot?.eventId ||
      record.status !== 'running' || record.cancelled) return 'cancelled';
    if (allowed) { prompt.automatic = true; return 'allowed-once'; }
    prompt.notify();
    return next();
  }, { prepend: true });
  // Recover only committed reads from this exact event. The host rechecks
  // ownership and withdrawal against its original read receipt. In particular
  // never replay an organize request, an unfinished call, or a different turn.
  const restoreExperience = async (record, eventId, events) => {
    if (record.bot.eventId !== eventId || !mayReadExperience(record)) return;
    const calls = new Map(), reads = new Map();
    for (const { type, data } of events) {
      if (type === 'user/message' && data.source?.kind === 'worldlinebox-bot') break;
      if (type === 'tool/call' && data.name === 'memory_experience') calls.set(data.callId, data.arguments);
      if (type !== 'tool/result' || data.message.isError) continue;
      const id = data.message.toolCallId;
      if (calls.has(id) && textOf(data.message) === JSON.stringify(experienceReceipt(record, id))) reads.set(id, calls.get(id));
    }
    const signal = AbortSignal.timeout(10000);
    for (const [id, raw] of [...reads].slice(-experiencePageLimit)) {
      if (signal.aborted) break;
      try {
        const args = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (args?.operation !== 'read') continue;
        const result = await workerCallback(record, 'memory_experience', args, id, signal, nativeCallRef(record, record.agent, id));
        if (record.bot.eventId === eventId && mayReadExperience(record)) experiencePageResult(record, id, result, diaryFrames);
      } catch { /* A revoked or expired source remains a receipt. */ }
    }
  };
  const registerWorkerHostTools = (record, agent, additions) => {
    record.workerToolAgents ??= new Map();
    record.workerGuideHistory ??= new WeakMap();
    record.observationLimits ??= new WeakMap();
    record.workspaceTools ??= new WeakMap();
    let registrations = record.workerToolAgents.get(agent);
    const previous = registrations && [...registrations.keys()];
    if (!registrations) {
      registrations = new Map();
      record.workerToolAgents.set(agent, registrations);
      const releaseSchedules = agent.ctx.tools.restrict({ deny: nativeScheduleTools });
      const release = () => {
        releaseSchedules();
        for (const entry of registrations.values()) entry.dispose();
        registrations.clear();
        record.workerToolAgents.delete(agent);
        record.workerGuideHistory.delete(agent);
        record.observationLimits.get(agent)?.();
        record.observationLimits.delete(agent);
        for (const dispose of record.workspaceTools.get(agent) ?? []) dispose();
        record.workspaceTools.delete(agent);
      };
      // A subagent can retire before its owner switches to another turn.
      // Never refresh registrations against an already disposed scope.
      record.disposers.push(agent.ctx.effect(() => release));
    }
    const ownsStage = !record.callbackOwner && String(agent.session.id) === record.id;
    const owner = record.callbackOwner ?? record;
    const allowed = () => ownsStage ? owner.bot.workerTools ?? [] :
      (owner.bot.workerTools ?? []).filter(schema => !rootOnlyTool(schema.name)).map(childGuide);
    const visible = schema => !owner.bot.visibleWorkerTools || owner.bot.visibleWorkerTools.includes(schema.name);
    const available = () => allowed().filter(visible);
    // An observation can temporarily hide ordinary chat tools without granting
    // them back to the observation or forgetting what the user already opened.
    // Dropped grants are removed from both lists immediately on revocation.
    const restricted = owner.bot.visibleWorkerTools !== undefined;
    // Automatic observations receive frames inline. Temporarily remove inherited
    // native tools as well as narrowing the host catalog. Restore on the next
    // ordinary turn without changing the lane's long-lived access policy.
    if (restricted && !record.observationLimits.has(agent)) {
      record.observationLimits.set(agent, record.bot.workerAccess === 'full'
        ? restrictBotTools(agent, [], name => available().some(tool => tool.name === name))
        : agent.ctx.tools.restrict({ allow: [] }));
    } else if (!restricted && record.observationLimits.has(agent)) {
      record.observationLimits.get(agent)();
      record.observationLimits.delete(agent);
    }
    // The companion's session browser is local to the agent, so inherited
    // restrictions alone do not remove it.
    const hideSessions = restricted || owner.bot.memoryRestricted;
    if (hideSessions && record.workspaceTools.has(agent)) {
      for (const dispose of record.workspaceTools.get(agent)) dispose();
      record.workspaceTools.delete(agent);
    } else if (!hideSessions && !record.workspaceTools.has(agent)) {
      record.workspaceTools.set(agent, registerWorkspaceSessions(ctx, record, {
        sessions, create: input => createBot(input, record.callbackOwner ?? record), refresh: refreshWorkerHostTools,
        emit, retiredSessions, settle: target => { if (target) void settle(target); },
      }, agent));
    }
    const normal = companionToolSelection(agent, allowed(), record.workerGuideHistory.get(agent), restricted ? [] : additions);
    const schemas = restricted ? companionToolSelection(agent, available(), previous, additions) : normal;
    record.workerGuideHistory.set(agent, normal.map(tool => tool.name));
    for (const [name, entry] of registrations) {
      if (entry.owner !== owner || !schemas.some(schema => schema.name === name && JSON.stringify(schema) === entry.schema)) { entry.dispose(); registrations.delete(name); }
    }
    for (const schema of schemas) {
      if (registrations.has(schema.name)) continue;
      const unregister = agent.ctx.tools.register({ ...schema,
        output: { schema: { type: 'object', properties: { result: {} }, required: ['result'], additionalProperties: false },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value.result) }] },
        async execute(args, exec) {
          if (recordFor(exec.agent) !== record || exec.signal.aborted) throw new Error('The host tool is outside this worker task.');
          if (meetingTool(schema.name) && (!ownsStage || record.status !== 'running' || exec.agent !== record.agent)) throw new Error('Only the active meeting session can control the stage.');
          if (schema.name === 'companion_desktop_capture' && (!ownsStage || record.status !== 'running' || exec.agent !== record.agent)) throw new Error('Desktop capture belongs to the active user turn.');
          if (!live || !visible(schema) || !owner.bot.workerTools?.some(tool => tool.name === schema.name)) throw new Error('This application has been disconnected.');
          const ref = nativeCallRef(record.callbackOwner ?? record, exec.agent, exec.callId);
          if (schema.name === 'call_present') {
            const eventId = record.bot.eventId;
            const publication = (record.presentationTail ?? Promise.resolve()).then(() => {
              exec.signal.throwIfAborted();
              if (record.bot.eventId !== eventId || record.status !== 'running') throw new Error('This meeting turn has ended.');
              return workerCallback(record, schema.name, args, ref.callId, exec.signal, ref);
            });
            record.presentationTail = publication.then(() => undefined, () => undefined);
            return { result: await publication };
          }
          if (schema.name === 'memory_experience' && (!ownsStage || record.status !== 'running' ||
            exec.agent !== record.agent || !mayReadExperience(record))) throw Error('只能在当前私聊中查阅日常经历。');
          const eventId = record.bot.eventId;
          const result = await workerCallback(record, schema.name, args, ref.callId, exec.signal, ref);
          if (schema.name === 'memory_experience' && args.operation === 'read') {
            exec.signal.throwIfAborted();
            if (!live || record.status !== 'running' || eventId !== record.bot.eventId || !mayReadExperience(record))
              throw Error('本次查阅已结束。');
            return { result: experiencePageResult(record, ref.callId, result, diaryFrames) };
          }
          if (schema.name !== 'companion_guide') return { result };
          exec.signal.throwIfAborted();
          if (!live || record.workerToolAgents.get(agent) !== registrations) throw new Error('This guide is no longer active.');
          const tools = guidedToolNames(result, args, available());
          if (tools.length) registerWorkerHostTools(record, agent, tools);
          return { result: { ...result, tools } };
        },
      });
      let live = true;
      const dispose = () => { if (live) { live = false; unregister(); } };
      registrations.set(schema.name, { owner, schema: JSON.stringify(schema), dispose });
    }
  };
  const refreshWorkerHostTools = owner => {
    for (const agent of owner.workerToolAgents?.keys() ?? []) registerWorkerHostTools(owner, agent);
    for (const child of sessions.values()) if (child.callbackOwner === owner) {
      for (const agent of child.workerToolAgents?.keys() ?? []) registerWorkerHostTools(child, agent);
    }
  };
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    const id = String(agent.session.id), record = sessions.get(id) ?? workerOwners.get(id);
    if (!record) return;
    observeAssistantStream(record, id, frame, value => emit(record, value));
  });
  ctx.on('agent/error', ({ agent, error }) => {
    const record = sessions.get(String(agent.session.id));
    if (record) { record.reason = { kind: 'error' }; record.lastError = String(error); emit(record, { type: 'error', text: String(error), stage: 'failed' }); }
  });
  // A stale tool step must not register a timer in the wrong scheduler.
  ctx.effect(() => ctx.tools.guard(execution => {
    const record = recordFor(execution.agent);
    if (!record) return;
    if (record.bot && nativeScheduleTools.includes(execution.name))
      return '伙伴日程须通过盒子的 companion_guide 查询 schedule，使用 companion_schedule。尚未执行。';
    const projection = (record.callbackOwner ?? record).bot?.visibleWorkerTools;
    if (projection && !projection.includes(execution.name)) return 'This tool is unavailable during observation.';
    if ((record.callbackOwner || execution.agent !== record.agent) && rootOnlyTool(execution.name)) return 'Only the active companion can use this tool.';
    if (record.policy.tools && !record.policy.tools.includes(execution.name)) return 'This tool is outside the task selection.';
    if (execution.name === 'skill' && record.policy.skills && !record.policy.skills.includes(execution.arguments?.name)) return 'This skill is outside the task selection.';
  }));
  ctx.on('tools/execute', async (execution, next) => {
    const record = recordFor(execution.agent);
    if (execution.name === 'pwsh' || execution.name === 'bash') await refreshShellPackageSources(execution.signal);
    if (execution.name === 'wait_agent' && record?.bot?.role === 'worker' && record.status === 'running'
      && execution.agent === record.agent && !record.callbackOwner
      && (!record.bot.visibleWorkerTools || record.bot.visibleWorkerTools.includes('companion_wait'))
      && record.bot.workerTools?.some(tool => tool.name === 'companion_contact' || tool.name === 'message_peer')) {
      const teams = ctx.get('agentTeams');
      if (teams?.tryMembership?.(execution.agent) && teams.listMembers(execution.agent).some(member =>
        member.id !== execution.agent.id && ['running', 'provisioning'].includes(member.status))) return next();
      const ref = nativeCallRef(record, execution.agent, execution.callId);
      const result = await workerCallback(record, 'companion_wait', { timeout_ms: execution.arguments?.timeout_ms }, ref.callId, execution.signal, ref);
      if (result.status !== 'unhandled') {
        // DSH validates the native wait_agent result against its own schema.
        // Carry the companion payload as context for the next model step.
        const { freezeMessage } = await import('@deepseek-ai/dsh-llm');
        const value = { timedOut: result.timedOut === true };
        const notice = freezeMessage({
          id: 'worldlinebox-bot-peer-results:' + record.bot.eventId + ':' + ref.callId,
          role: 'user', source: { kind: peerWaitNoticeKind, form: 'notice', summary: '伙伴分工结果' },
          content: [{ type: 'text', text: JSON.stringify({ kind: 'worldlinebox-peer-wait', ...result }) }],
        });
        return { isError: false, value, content: [{ type: 'text', text: JSON.stringify(value) }], additionalContexts: [notice] };
      }
    }
    if (!record?.bot || execution.name !== 'ask_user_question') return next();
    const questions = execution.arguments?.questions;
    if (!Array.isArray(questions) || !questions.length) throw new Error('Ask at least one question.');
    const ref = nativeCallRef(record.callbackOwner ?? record, execution.agent, execution.callId);
    const question = questions.map(item => item.question + (item.detail ? '\n' + item.detail : '') + (item.options?.length
      ? '\n' + item.options.map(option => typeof option === 'string' ? option : option.label + (option.description ? '：' + option.description : '')).join('\n') : '')).join('\n\n');
    const answer = await workerCallback(record, 'chat_ask_user', { question }, ref.callId, execution.signal, ref);
    const text = typeof answer === 'string' ? answer : answer.text;
    const answers = questions.map(item => ({ id: item.id, selected: [], custom: text }));
    return { isError: false, value: { answers }, content: [{ type: 'text', text: JSON.stringify({ answers }) }] };
  }, { prepend: true });
  const decorateBot = record => {
    const accessDisposers = record.bot.role === 'worker' ? record.accessDisposers ??= [] : record.disposers;
    if (record.bot.role === 'worker') record.disposers.push(() => { for (const dispose of record.accessDisposers.splice(0)) dispose(); });
    if (record.bot.role === 'worker') {
      registerWorkerHostTools(record, record.agent);
    }
      if (record.bot.role === 'brain') {
        const callback = record.bot.callback;
        const endpoint = new URL(callback.url);
        if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || endpoint.pathname !== '/bot/tool'
          || !/^[a-f0-9]{64}$/.test(callback.token)) throw new Error('Invalid companion tool callback.');
        const registered = new Set();
        const registerBrainTools = additions => {
          const selected = companionToolSelection(record.agent, record.bot.tools, registered.size ? [...registered] : undefined, additions);
          for (const schema of selected) {
            if (registered.has(schema.name)) continue;
            record.disposers.push(record.agent.ctx.tools.register({
              ...schema,
              output: { schema: { type: 'object', properties: { result: {} }, required: ['result'], additionalProperties: false },
                render: (_args, value) => [{ type: 'text', text: typeof value.result === 'string' ? value.result : JSON.stringify(value.result) }] },
              async execute(args, execution) {
                if (execution.agent !== record.agent || !record.bot.eventId) throw new Error('Companion tool has no admitted lane event.');
                const current = record.bot.callback;
                const response = await fetch(current.url, { method: 'POST', signal: AbortSignal.any([execution.signal, AbortSignal.timeout(120000)]),
                  headers: { authorization: 'Bearer ' + current.token, 'content-type': 'application/json' },
                  body: JSON.stringify({ laneId: record.bot.laneId, eventId: record.bot.eventId, name: schema.name, args, callId: execution.callId }) });
                if (!response.ok) throw new Error('Companion tool gateway rejected ' + schema.name + ' (' + response.status + ').');
                const body = await response.json();
                if (schema.name === 'companion_guide' && body.ok === true) {
                  execution.signal.throwIfAborted();
                  const tools = guidedToolNames(body.result, args, record.bot.tools);
                  if (tools.length) registerBrainTools(tools);
                  return { result: { ...body, result: { ...body.result, tools } } };
                }
                if (diaryLane(record.bot)) {
                  execution.signal.throwIfAborted();
                  if (!body.ok || record.status !== 'running') throw Error('The diary observation is no longer active.');
                  return { result: schema.name === 'presence_records' ? diaryPageResult(record, execution.callId, body.result, diaryFrames) : body.result };
                }
                return { result: body };
              },
            }));
            registered.add(schema.name);
          }
        };
        registerBrainTools();
      }
      const prompt = record.agent.ctx.get('systemPrompt');
      if (!prompt) throw new Error('DSH system prompt service is unavailable.');
      record.disposers.push(prompt.section({ name: 'worldlinebox-companion', order: 0, complete: true, interpolate: false, text: () => record.bot.system }));
      if (record.bot.role === 'worker' || privateMemoryLane(record.bot)) record.disposers.push(prompt.context({
        name: 'vcp-memory', order: 0, required: true, interpolate: false, text: () => record.bot.memoryContext ?? '',
      }));
      record.disposers.push(record.agent.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
        const value = await next(); return { ...value, ...(record.bot.role === 'brain' ? {
          contexts: privateMemoryLane(record.bot) ? value.contexts.filter(context => context.name === 'vcp-memory') : [],
        } : {}),
          variables: { ...value.variables, ...(record.agent.model?.current?.() ?? record.bot.selection) } };
      }, { prepend: true }));
    if (record.bot.role === 'brain' || record.bot.workerAccess !== 'full') {
      // restrict() addresses global/inherited tools only. Callback tools are
      // Agent-local registrations, and naming them here rejects lane creation.
      // Native presets differ across DSH versions. restrict() rejects unknown
      // names, so keep only the available subset of the fixed allowlist.
      const inherited = record.bot.role === 'brain' ? [] : ctx.tools.getAll(record.agent);
      const allow = scopedWorkerTools.filter(name => inherited.some(tool => tool.name === name));
      accessDisposers.push(restrictBotTools(record.agent, allow, name => record.policy.tools.includes(name)
        && (!record.bot.visibleWorkerTools || record.bot.visibleWorkerTools.includes(name))));
    }
    if (record.bot.role === 'worker' && record.bot.workerAccess !== 'full') accessDisposers.push(record.agent.ctx.on('tools/pre-execute', async (execution, next) => {
      const args = execution.arguments ?? {}, fs = record.agent.ctx.get('fs');
      const cwd = record.agent.ctx.get('workingDirectory')?.get(record.agent.session) ?? record.cwd;
      const paths = ['read', 'read_image', 'write', 'edit'].includes(execution.name) ? [args.file_path]
        : execution.name === 'working_directory' && args.cd !== undefined ? [args.cd]
          : execution.name === 'present' ? (args.files ?? []).map(file => file.path) : [];
      for (const filename of paths) {
        if (!fs || typeof filename !== 'string') return { kind: 'deny', reason: 'The task file reference is unavailable.' };
        const root = await fs.resolve(record.cwd, { signal: execution.signal });
        const target = await fs.resolve(filename, { cwd, signal: execution.signal });
        if (!fs.contains(root, target)) return { kind: 'deny', reason: 'This task may access only files in its own authorized workspace.' };
      }
      return next();
    }, { prepend: true }));
    if (record.bot.role === 'worker') setWorkerAccess(record.agent, record.bot.workerAccess === 'full');
    else record.agent.session.append('sandbox/mode', { mode: 'workspace-write' });
  };
  const ensureBotPreset = () => registeredPreset.refresh();
  const createBot = async (input, callbackOwner) => {
    if (stoppingSessions.has(input.sessionId)) throw Error('Native Session is stopping.');
    const record = { id: input.sessionId, cwd: input.cwd, preset: 'companion', callbackOwner, policy: input.role === 'brain' ? { tools: input.tools.map(tool => tool.name) }
      : input.workerAccess === 'full' ? {} : { tools: [...scopedWorkerTools, ...(input.workerTools ?? []).map(tool => tool.name)] },
      events: [], clients: new Set(), next: 0, revision: 0, admissions: 1, status: 'idle', text: '', stream: '', lastPublish: 0,
      artifacts: [], disposers: [], eventBytes: 0, bot: input, lastUsed: Date.now(), openingUntil: Date.now() + 30000 };
    const project = botProjectDirectory(input);
    await mkdir(input.cwd, { recursive: true }); await mkdir(project, { recursive: true });
    const currentPreset = await ensureBotPreset(), preset = currentPreset.id;
    record.preset = preset; record.presetRevision = currentPreset.revision;
    const validateSession = agent => {
      if (![project, input.cwd].some(directory => path.resolve(directory) === path.resolve(agent.session.header.cwd ?? '')))
        throw new Error('Companion Session project ownership differs.');
      const events = agent.session.snapshotEvents();
      const audience = events.find(event => event.type === 'user/message' && event.data.source?.worldlineboxAudience)?.data.source.worldlineboxAudience;
      if (audience && (audience.conversationId !== input.audience?.conversationId || audience.kind !== input.audience?.kind || audience.purpose !== input.audience?.purpose))
        throw new Error('Native Session audience ownership differs.');
      if (!audience && input.audience && !agent.session.header.parentSession && events.some(event => event.type === 'user/message'))
        throw new Error('An unlabelled legacy Session cannot acquire a new audience.');
    };
    const setup = async (scope, agent, adopted = false) => {
      validateSession(agent);
      bridgeOwnedAgents.add(agent);
      if (!adopted) await registeredPreset.use(async actual => {
        await ctx.agentPresets.mount(scope, actual.id);
        record.preset = actual.id; record.presetRevision = actual.revision;
      });
      record.agent = agent; sessions.set(record.id, record); decorateBot(record);
      // Session.model restores its durable pending selection before the first
      // request. Initial agentOptions alone cannot replace a historical route
      // (including an old cancel-only route). Select the actual model during
      // setup, before a recovered inbox can drive the native loop.
      if (input.cancelIntent !== true) agent.model?.select?.(input.selection);
      // A recovered cancel intent must not wake a persisted worker inbox
      // before the subsequent authenticated cancel reconciliation request.
      if (input.cancelIntent === true) {
        record.bot.cancelHadInbox = [...agent.inbox.nextTurn, ...agent.inbox.nextStep].some(message => message.id === 'worldlinebox-bot:' + input.eventId);
        record.bot.suspended = input.suspendIntent === true;
        agent.cancel({ kind: 'user' }, { keepInbox: input.suspendIntent === true });
      }
      await prepareBotWorkspace(ctx, record, input);
    };
    record.setup = setup;
    const adopt = async agent => {
      validateSession(agent);
      if (nativeSessionBusy(ctx, agent)) throw new Error('Companion lane is busy.');
      // The Web controller already owns the writer and mounted preset. Attach
      // to that exact Agent under native maintenance; never resume a second
      // writer or remount its plugins. Detaching releases only our decorators.
      try { await agent.runMaintenance(() => setup(agent.ctx, agent, true)); }
      catch (error) { if (/already has active work/.test(String(error?.message))) throw new Error('Companion lane is busy.', { cause: error }); throw error; }
      return { agent, borrowed: true, dispose: async () => { for (const dispose of record.disposers.splice(0)) dispose(); } };
    };
    try {
      try { record.handle = diaryLane(input) ? await createDiarySession(ctx, input, { cwd: project, agentPreset: preset }, setup, () => botReadReceipt(record, input.eventId))
        : ctx.agents.get(input.sessionId) ? await adopt(ctx.agents.get(input.sessionId))
        : await ctx.agents.resume({ resumeSessionId: input.sessionId, agentOptions: input.selection, setup }); }
      catch (error) {
        if (diaryLane(input)) throw error;
        const live = ctx.agents.get(input.sessionId);
        if (!record.agent && live) record.handle = await adopt(live);
        else if (error.name === 'SessionPersistenceNotFoundError')
          record.handle = await ctx.agents.create({ sessionId: input.sessionId, meta: { cwd: project, agentPreset: preset }, agentOptions: input.selection, setup });
        else throw error;
      }
      record.agent = record.handle.agent;
      record.workspace = await registerBotWorkspace(ctx, record, input);
      record.bot.inputContextCommitted = record.agent.session.snapshotEvents().some(event => event.type === 'user/message' && event.data.id === 'worldlinebox-bot:' + input.eventId);
      const restoredEvents = record.agent.session.snapshotEvents();
      const storedAudience = restoredEvents.find(event => event.type === 'user/message' && event.data.source?.worldlineboxAudience)?.data.source.worldlineboxAudience;
      if (storedAudience && (storedAudience.conversationId !== input.audience?.conversationId || storedAudience.kind !== input.audience?.kind || storedAudience.purpose !== input.audience?.purpose)) throw new Error('Native Session audience ownership differs.');
      if (!storedAudience && input.audience && !record.agent.session.header.parentSession && restoredEvents.some(event => event.type === 'user/message')) throw new Error('An unlabelled legacy Session cannot acquire a new audience.');
      const turnStart = restoredEvents.findIndex(event => event.type === 'user/message' && event.data.id === 'worldlinebox-bot:' + input.eventId);
      if (turnStart >= 0) record.artifacts = restoredEvents.slice(turnStart + 1).filter(event => event.type === 'deliverables/presented').flatMap(event => event.data.files);
      record.admissions--;
      // Native persistence owns the recovered inbox; retry reconciles the same admission.
      const queued = [...record.agent.inbox.nextTurn, ...record.agent.inbox.nextStep].some(message => message.id === 'worldlinebox-bot:' + input.eventId);
      record.status = record.agent.status !== 'idle' && (record.bot.inputContextCommitted || queued) ? 'running' : 'idle';
      emit(record, { type: 'ready', stage: 'session', summary: '伙伴主脑原生会话已就绪' });
      if (record.status === 'running') void settle(record);
      return record;
    } catch (error) { sessions.delete(record.id); for (const dispose of record.disposers) dispose(); await record.handle?.dispose(); throw error; }
  };
  // DSH asks every handle owner to release the entire deletion set before
  // it acquires the writers. A borrowed Web Agent only loses our decorators.
  const releaseSession = async id => {
    await botOpenings.get(id)?.catch(() => undefined);
    const record = sessions.get(id);
    if (!record?.bot) return;
    await record.botMutation;
    if (sessions.get(id) !== record) return;
    record.cancelled = true;
    record.agent.cancel({ kind: 'user' });
    await stopWorkerBackground(record, false, false);
    await record.agent.whenIdle();
    // The registry gives stop listeners three seconds by default. Do not
    // release the writer underneath a pending admission or its receipt.
    const deadline = Date.now() + 3000;
    while (record.admissions || record.waiting) {
      if (Date.now() >= deadline) throw Error('Companion session is still settling.');
      await wait(10);
    }
    await record.finishing;
    await ctx.sessions.flush(record.agent.session);
    await record.handle.dispose();
    clearTimeout(record.contextTimer);
    for (const client of record.clients) client.end();
    sessions.delete(id);
    forgetWorkerOwners(record);
    diaryFrames.delete(id);
  };
  ctx.on('workspace/session-stop', async ({ sessionIds }) => {
    await Promise.all(sessionIds.map(id => {
      if (!stoppingSessions.has(id)) {
        stoppingSessions.set(id, releaseSession(id).finally(() => stoppingSessions.delete(id)));
      }
      return stoppingSessions.get(id);
    }));
  });
  ctx.on('workspace/session-deleted', ({ sessionIds }) => {
    for (const id of sessionIds) {
      for (const client of contextSubscribers.get(id) ?? []) client.end();
      contextSubscribers.delete(id);
    }
  });
  const deferWorkerPresetRefresh = (record, target) => {
    if (record.presetRevision === target.revision || record.bot?.role !== 'worker') return;
    // runMaintenance can park a wake only while its task remains active. Native
    // handle.dispose then awaits scope/persistence teardown before unregistering
    // the Agent, and has no public atomic ingress-close/rebind transaction.
    // Retain the original scope instead of losing direct Workbench/plugin input
    // during that asynchronous gap. New tasks mount the current generation.
    record.presetDeferredReason = '已有任务保留原生能力作用域；当前运行时没有带入站隔离的会话迁移接口，新作用域能力将用于新任务。';
  };
  // Diagnostic discovery mounts a native scope but never submits a prompt.
  const createDiscovery = async input => {
    if (typeof input.sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(input.sessionId)
      || typeof input.cwd !== 'string' || !path.isAbsolute(input.cwd)) throw new Error('Invalid diagnostic Session identity or workspace.');
    // A native session is bound to its original workspace, including across restarts.
    // Two companions may discover the same shared preset under the same caller ID.
    const id = 'wlb-discovery-' + createHash('sha256').update(JSON.stringify([input.sessionId, path.resolve(input.cwd)])).digest('hex');
    const existing = sessions.get(id); if (existing) return existing;
    const preset = input.preset ?? ctx.agentPresets.defaultId;
    const { sessionId } = await ctx.sessionController.create({ sessionId: id, cwd: input.cwd, agentPreset: preset });
    const found = await ctx.sessionController.resolveAgent(sessionId); if (found.error) throw found.error;
    const record = { id: String(sessionId), cwd: input.cwd, preset, agent: found.agent, policy: {},
      events: [], clients: new Set(), next: 0, revision: 0, admissions: 0, status: 'idle', text: '', artifacts: [], disposers: [], eventBytes: 0 };
    sessions.set(record.id, record); return record;
  };
  const json = (response, value, status = 200) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
  const body = async (request, maximum = 1024 * 1024) => {
    const chunks = []; let bytes = 0;
    for await (const chunk of request) { bytes += chunk.length; if (bytes > maximum) throw new Error('Bridge request exceeds the input limit.'); chunks.push(chunk); }
    return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  };
  const server = http.createServer((request, response) => {
    void (async () => {
      if (!authorized(request)) { json(response, { error: 'Unauthorized' }, 401); return; }
      const url = new URL(request.url, 'http://127.0.0.1');
      if (request.method === 'POST' && url.pathname === '/bot/topics') {
        json(response, await nativeTopicStates(ctx, await body(request), AbortSignal.timeout(15000))); return;
      }
      if (request.method === 'POST' && url.pathname === '/bot/context-timeline') {
        const input = await body(request);
        if (typeof input.laneId !== 'string' || !input.laneId || input.laneId.length > 300
          || input.sessionId !== 'wlb-bot-' + createHash('sha256').update(input.laneId).digest('hex')) throw Error('Invalid native context identity.');
        const record = sessions.get(input.sessionId);
        if (record && record.bot?.laneId !== input.laneId) throw Error('Native context Session ownership differs.');
        const live = record?.agent ?? ctx.agents.get(input.sessionId);
        let events;
        try {
          if (live) {
            await ctx.sessions.flush(live.session);
            events = live.session.snapshotEvents();
          } else {
            const handle = await ctx.get('sessionPersistence').open(input.sessionId, 'read', { signal: AbortSignal.timeout(15000) });
            try { events = (await handle.read(0, undefined, { signal: AbortSignal.timeout(15000) })).events; }
            finally { await handle.close(); }
          }
        } catch (error) {
          if (error?.name !== 'SessionPersistenceNotFoundError') throw error;
          json(response, { source: 'dsh-native-context', sessionId: input.sessionId, state: 'empty', sampledAt: new Date().toISOString(), entries: [], totalEntries: 0 }); return;
        }
        json(response, nativeContextTimeline(events, input.sessionId)); return;
      }
      if(request.method==='POST'&&url.pathname==='/bot/topic-context'||request.method==='GET'&&url.pathname==='/bot/topic-context-events'){
        const input=request.method==='GET'?Object.fromEntries(url.searchParams):await body(request);
        if(typeof input.laneId!=='string'||!input.laneId||input.laneId.length>300||input.sessionId!=='wlb-bot-'+createHash('sha256').update(input.laneId).digest('hex'))throw Error('Invalid native context identity.');
        const record=sessions.get(input.sessionId);if(record&&record.bot?.laneId!==input.laneId)throw Error('Native context Session ownership differs.');
        const result=await ctx.sessionController.projections({sessionId:input.sessionId},AbortSignal.timeout(15000));
        const sample=nativeContextSample(input.sessionId,result,undefined,ctx.agents.get(input.sessionId));
        if(request.method==='POST'){json(response,sample);return;}
        const subscribers=contextSubscribers.get(input.sessionId)??new Set();contextSubscribers.set(input.sessionId,subscribers);
        subscribers.add(response);clients.add(response);
        response.writeHead(200,{'content-type':'application/x-ndjson','cache-control':'no-store'});response.write(JSON.stringify(sample)+'\n');
        // Close the gap between an awaited cold read and live subscription.
        const live=ctx.agents.get(input.sessionId);if(live)publishNativeContext(live.session);
        const heartbeat=setInterval(()=>{if(!response.destroyed)response.write('\n');},15000);heartbeat.unref();
        response.once('close',()=>{clearInterval(heartbeat);subscribers.delete(response);clients.delete(response);if(!subscribers.size)contextSubscribers.delete(input.sessionId);});return;
      }
      if (request.method === 'GET' && url.pathname === '/health') { json(response, { protocol, pid: process.pid, profile: ctx.get('profileContext')?.name, home: process.env.DSH_HOME,
        botLanes: [...sessions.values()].filter(record => record.bot).length, botCompactions: [...sessions.values()].reduce((sum, record) => sum + (record.compactions ?? 0), 0),
        botRunningJobs: ownedJobs([...new Set([...sessions.values()].filter(record => record.bot).map(record => record.id).concat([...workerOwners.keys()]))]).length }); return; }
      if (request.method === 'POST' && url.pathname === '/idle') {
        await body(request);
        json(response, await inspectNativeIdle(ctx, { sessions, botOpenings, botCancelChecks, pendingWorkerQuestions, pluginMutations, closing })); return;
      }
      if (request.method === 'POST' && url.pathname === '/shutdown') {
        closing = true; json(response, { accepted: true }); setTimeout(() => process.emit('SIGTERM'), 20); return;
      }
      if (request.method === 'POST' && url.pathname === '/bot/cancel') {
        const input = await body(request);
        if (typeof input.laneId !== 'string' || !input.laneId.length || input.laneId.length > 600
          || input.sessionId !== 'wlb-bot-' + createHash('sha256').update(input.laneId).digest('hex')
          || typeof input.eventId !== 'string' || !input.eventId.length || input.eventId.length > 300
          || typeof input.cwd !== 'string' || !path.isAbsolute(input.cwd)) throw new Error('Invalid cancellation identity.');
        const previous = botCancelChecks.get(input.sessionId); let release;
        const checking = new Promise(resolve => { release = resolve; }); botCancelChecks.set(input.sessionId, checking);
        await previous;
        try {
        // Reconcile a never-admitted legacy task before mounting presets or
        // callback tools. A failed attachment is not evidence of admission.
        const opening = botOpenings.get(input.sessionId); if (opening) await opening.catch(() => undefined);
        const active = sessions.get(input.sessionId);
        if (active && (!active.bot || active.bot.laneId !== input.laneId || path.resolve(active.cwd) !== path.resolve(input.cwd))) throw new Error('Cancellation Session ownership differs.');
        if (active || ctx.agents.get(input.sessionId)) { json(response, { requiresAttachment: true }); return; }
        const prior = await botReadReceipt(input, input.eventId);
        if (prior && !['not-admitted'].includes(prior.status)) { json(response, { requiresAttachment: true }); return; }
        if (ownedJobs([input.sessionId]).length) { json(response, { requiresAttachment: true }); return; }
        const persistence = ctx.get('sessionPersistence');
        let handle, admitted = false, persisted = false;
        try {
          handle = await persistence.open(input.sessionId, 'read', { signal: AbortSignal.timeout(30000) }); persisted = true;
          const stored = await handle.read(handle.inheritedEventCount, undefined, { signal: AbortSignal.timeout(30000) });
          const messageId = 'worldlinebox-bot:' + input.eventId, inbox = { 'next-turn': [], 'next-step': [] };
          for (const event of stored.events) {
            if (event.type === 'user/message' && event.data.id === messageId || event.type === 'job/registered') admitted = true;
            if (event.type === 'agent/inbox/spliced') {
              const target = inbox[event.data.target]; if (!target) throw new Error('Unknown native inbox target.');
              target.splice(event.data.start, event.data.deleteCount, ...event.data.inserted);
            }
          }
          admitted ||= [...inbox['next-turn'], ...inbox['next-step']].some(message => message.id === messageId);
        } catch (error) { if (error.name !== 'SessionPersistenceNotFoundError') throw error; }
        finally { await handle?.close(); }
        // listDescendants requires an existing root. A missing root still must
        // be checked for orphaned child headers instead of swallowing that API
        // failure as proof that no background execution exists.
        const children = persisted ? await descendants(input.sessionId)
          : (await persistence.list({ signal: AbortSignal.timeout(30000) })).filter(value => value.header.parentSession === input.sessionId);
        if (children.length) { json(response, { requiresAttachment: true }); return; }
        if (admitted) { json(response, { requiresAttachment: true }); return; }
        // This durable fence is also checked by /turn, so a delayed original
        // submission cannot execute after an authoritative absence result.
        const pendingFile = path.join(receiptDirectory(input), input.sessionId + '-pending.json');
        let pending;
        try { pending = JSON.parse(await readFile(pendingFile, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (pending && pending.eventId !== input.eventId) throw new Error('Cancellation has another unresolved event.');
        await botWriteReceipt(input, { eventId: input.eventId, status: 'not-admitted', sessionId: input.sessionId });
        if (pending) await rm(pendingFile, { force: true });
        json(response, { accepted: false, absent: true, sessionId: input.sessionId, eventId: input.eventId }); return;
        } finally { release(); if (botCancelChecks.get(input.sessionId) === checking) botCancelChecks.delete(input.sessionId); }
      }
      if (request.method === 'POST' && url.pathname === '/bot/approval') {
        json(response, { accepted: !closing && questions.decide(await body(request)) }); return;
      }
      if(request.method==='POST'&&url.pathname==='/bot/guidance/check'){
        const input=await body(request);
        if(typeof input.laneId!=='string'||input.laneId.length>600||input.sessionId!=='wlb-bot-'+createHash('sha256').update(input.laneId).digest('hex')
          ||typeof input.cwd!=='string'||!path.isAbsolute(input.cwd)||typeof input.eventId!=='string'||!input.eventId.length||input.eventId.length>300
          ||typeof input.messageId!=='string'||!input.messageId.length||input.messageId.length>300||typeof input.text!=='string'||input.text.length>maxContextChars)throw Error('Invalid guidance inspection.');
        const receipt=await botReadReceipt(input,input.eventId+':guidance:'+input.messageId);
        if(receipt?.fingerprint&&receipt.fingerprint!==createHash('sha256').update(input.text).digest('hex')||receipt?.sessionId&&receipt.sessionId!==input.sessionId)throw Error('Guidance receipt identity differs.');
        if(receipt?.status==='accepted'){json(response,{accepted:true});return;}
        if(receipt?.status==='not-admitted'){json(response,{accepted:false});return;}
        const event=await botReadReceipt(input,input.eventId);
        if(!receipt&&event?.status==='complete'&&event.result?.sessionId===input.sessionId){json(response,{accepted:false});return;}
        json(response,{unknown:true});return;
      }
      if(request.method==='POST'&&url.pathname==='/bot/topic-title'){
        const input=await body(request);
        if(typeof input.laneId!=='string'||input.laneId.length>600||input.sessionId!=='wlb-bot-'+createHash('sha256').update(input.laneId).digest('hex')
          ||typeof input.cwd!=='string'||!path.isAbsolute(input.cwd)||typeof input.title!=='string'||!input.title.trim()||input.title.length>100
          ||!Number.isSafeInteger(input.revision)||input.revision<1)throw Error('Invalid topic title update.');
        const operation=(topicTitleChanges.get(input.sessionId)??Promise.resolve()).catch(()=>undefined).then(async()=>{
        const filename=path.join(input.cwd,'.worldlinebox-brain',input.sessionId+'-title.json');
        let previous;try{previous=JSON.parse(await readFile(filename,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
        if(previous?.revision>input.revision){json(response,{renamed:true,superseded:true});return;}
        if(previous?.revision===input.revision&&previous.title!==input.title)throw Error('Topic title revision has different content.');
        const record=sessions.get(input.sessionId);
        if(record&&(!record.bot||record.bot.laneId!==input.laneId||path.resolve(record.cwd)!==path.resolve(input.cwd)))throw Error('Topic title ownership differs.');
        // The controller resolves cold sessions into a live Agent. Own that
        // temporary handle ourselves so rename cannot leave a second writer
        // blocking the next normal companion attachment. Never wake old inbox
        // work without its authenticated model/tool/callback configuration.
        let temporary,acceptedTitle;
        try{
          if(!record&&!ctx.agents.get(input.sessionId))temporary=await ctx.agents.resume({resumeSessionId:input.sessionId,setup:(_scope,agent)=>{
            if(agent.inbox.nextTurn.length||agent.inbox.nextStep.length)throw Error('Cold topic has pending native work; wait for its authenticated task attachment.');
          }});
          const result=await ctx.sessionController.rename({sessionId:input.sessionId,title:input.title});
          const agent=record?.agent??temporary?.agent??ctx.agents.get(input.sessionId);if(agent)await ctx.sessions.flush(agent.session);
          await botAtomicJson(filename,{revision:input.revision,title:input.title});acceptedTitle=result.title;
        }finally{await temporary?.dispose();}
        json(response,{renamed:true,title:acceptedTitle});
        });topicTitleChanges.set(input.sessionId,operation);try{await operation;}finally{if(topicTitleChanges.get(input.sessionId)===operation)topicTitleChanges.delete(input.sessionId);}return;
      }
      if (request.method === 'POST' && url.pathname === '/bot/lanes') {
        const input = await body(request);
        input.workerTools ??= [];
        if (input.visibleWorkerTools !== undefined && (input.role !== 'worker' || !Array.isArray(input.visibleWorkerTools)
          || input.visibleWorkerTools.length > 64 || input.visibleWorkerTools.some(name => typeof name !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(name)))) {
          throw new Error('Invalid worker tool visibility.');
        }
        if (input.checkRetiredSessions !== undefined && typeof input.checkRetiredSessions !== 'boolean') throw new Error('Invalid workspace Session policy.');
        if (input.audience !== undefined && (!input.audience || typeof input.audience.conversationId !== 'string' || !input.audience.conversationId.length || input.audience.conversationId.length > 200
          || !['direct', 'group', 'peer', 'world'].includes(input.audience.kind) || input.audience.purpose !== undefined && input.audience.purpose !== 'memory-work'
          || !Array.isArray(input.audience.allowedConversationIds) || input.audience.allowedConversationIds.length > 5000
          || input.audience.allowedConversationIds.some(id => typeof id !== 'string' || !id.length || id.length > 200)
          || !input.audience.allowedConversationIds.includes(input.audience.conversationId))) throw new Error('Invalid native Session audience.');
        if (!/^[A-Za-z0-9_-]{1,200}$/.test(input.sessionId) || typeof input.cwd !== 'string' || !path.isAbsolute(input.cwd) || typeof input.laneId !== 'string' || input.laneId.length > 600
          || !['brain', 'worker'].includes(input.role) || input.workerAccess !== undefined && !['scoped', 'full'].includes(input.workerAccess)
          || typeof input.system !== 'string' || !input.system.trim() || input.system.length > modelContextChars(input.model)
          || input.memoryContext !== undefined && typeof input.memoryContext !== 'string'
          || input.memoryRestricted !== undefined && typeof input.memoryRestricted !== 'boolean'
          || !Array.isArray(input.tools) || input.tools.length > 24 || input.tools.some(tool => !tool || !/^[a-z][a-z0-9_]{0,63}$/.test(tool.name)
            || typeof tool.description !== 'string' || !tool.parameters || typeof tool.parameters !== 'object')
          || new Set(input.tools.map(tool => tool.name)).size !== input.tools.length
          || !Array.isArray(input.workerTools) || input.workerTools.length > 64 || input.workerTools.some(tool => !tool || !/^[a-z][a-z0-9_]{0,63}$/.test(tool.name)
            || typeof tool.description !== 'string' || !tool.parameters || typeof tool.parameters !== 'object')
          || new Set(input.workerTools.map(tool => tool.name)).size !== input.workerTools.length) throw new Error('Invalid companion lane configuration.');
        if (diaryLane(input) && input.tools.some(tool => !diaryReadTools.has(tool.name))) throw Error('Invalid diary tool selection.');
        if (input.laneId.startsWith('experience-diary-') && (input.role !== 'brain' || input.tools.length || input.workerTools.length
          || input.audience?.purpose !== 'memory-work' || !['direct', 'peer', 'group'].includes(input.audience.kind)
          || input.audience.allowedConversationIds.length !== 1)) throw Error('Invalid experience diary scope.');
        botProvider ??= createBotProvider(ctx, diaryFrames, id => {
          const record = sessions.get(String(id)) ?? workerOwners.get(String(id));
          const owner = (record?.callbackOwner ?? record)?.bot;
          return owner?.memoryRestricted ? owner : undefined;
        });
        const selection = (await botProvider).configure(input.cancelIntent === true
          ? { apiFormat: 'openai_chat', model: 'cancel-only', baseUrl: 'http://127.0.0.1:1', apiKey: 'cancel-only' } : input.model);
        if (stoppingSessions.has(input.sessionId)) throw Error('Native Session is stopping.');
        let record = sessions.get(input.sessionId);
        if (record?.handle?.released) {
          // An earlier archive released the Agent but its journal flush failed.
          // Retry the same receipt before opening or adopting another Agent.
          if (record.botMutationActive || record.cacheEvicting) throw Error('Companion lane is busy.');
          await record.handle.dispose();
          if (sessions.get(input.sessionId) === record) {
            for (const client of record.clients) client.end();
            sessions.delete(input.sessionId);
          }
          record = sessions.get(input.sessionId);
        }
        if (record?.cacheEvicting) throw new Error('The companion lane has an active maintenance admission.');
        const currentPreset = await ensureBotPreset();
        if (record?.bot?.role === 'worker' && record.presetRevision !== currentPreset.revision) deferWorkerPresetRefresh(record, currentPreset);
        if (record?.backgroundStop) await record.backgroundStop;
        input.workerAccess ??= 'scoped';
        if (record && (record.bot?.audience?.conversationId !== input.audience?.conversationId || record.bot?.audience?.kind !== input.audience?.kind || record.bot?.audience?.purpose !== input.audience?.purpose)) throw new Error('Native Session audience ownership differs.');
        // A cold sessions_send temporarily attaches under a cooperation ID.
        // Only its original, hash-bound lane may take back the idle session.
        const returning = record?.callbackOwner && record.bot.laneId === 'cooperate-' + record.id
          && record.id === 'wlb-bot-' + createHash('sha256').update(input.laneId).digest('hex');
        if (record && (!record.bot || record.bot.laneId !== input.laneId && !returning || record.bot.role !== input.role
          || path.resolve(record.cwd) !== path.resolve(input.cwd))) throw new Error('Companion Session ownership differs.');
        if (record?.finishing) await record.finishing;
        // A completed turn can be reconciled even if another topic owns the native host.
        if (input.reconcile === true && input.role === 'worker' && !input.cancelIntent
          && typeof input.eventId === 'string' && input.eventId.length && input.eventId.length <= 300
          && input.sessionId === 'wlb-bot-' + createHash('sha256').update(input.laneId).digest('hex')) {
          const saved = await botReadReceipt(input, input.eventId);
          if (completedBotTurn(saved, input.eventId, input.sessionId)) {
            json(response, { sessionId: input.sessionId, cursor: -1, result: saved.result }); return;
          }
        }
        if (!record) {
          let opening = botOpenings.get(input.sessionId);
          if (!opening) {
            const owned = [...sessions.values()].filter(value => value.bot);
            const busy = owned.filter(value => value.status === 'running' || value.admissions || value.botMutationActive || value.cacheEvicting || value.agent.status !== 'idle' || value.openingUntil > Date.now());
            const pending = [...botOpenings.keys()].filter(id => !sessions.has(id)).length;
            if (busy.length + pending >= botActiveLaneLimit) throw new Error('Companion native lane capacity is occupied by active tasks.');
            // Reserve before any await, and serialize cache disposal/admission.
            // Concurrent requests cannot evict the same Agent or over-admit.
            const admission = botOpeningAdmission.then(async () => {
              let owned = [...sessions.values()].filter(value => value.bot);
              const pendingCount = () => [...botOpenings.keys()].filter(id => !sessions.has(id)).length;
              while (owned.length >= botIdleCacheTarget || owned.length + pendingCount() > botActiveLaneLimit) {
                const idle = owned.filter(value => value.status !== 'running' && !value.admissions && !value.botMutationActive && !value.cacheEvicting && !(value.openingUntil > Date.now())
                  && value.agent.status === 'idle').sort((a, b) => a.lastUsed - b.lastUsed)[0];
                if (!idle) break;
                idle.cacheEvicting = true;
                const eviction = (async () => {
                  await stopWorkerBackground(idle, true, false); await ctx.sessions.flush(idle.agent.session); await idle.handle.dispose();
                  for (const client of idle.clients) client.end(); sessions.delete(idle.id); forgetWorkerOwners(idle);
                })();
                let timer;
                try { await Promise.race([eviction, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Native idle lane cache disposal timed out.')), 10000); })]); }
                catch {
                  // An unconfirmed disposal stays reserved and fenced. New
                  // independent work may use the remaining hard capacity.
                  // Retain the promise's rejection handler after the timeout.
                  void eviction.catch(() => undefined); break;
                } finally { clearTimeout(timer); }
                owned = [...sessions.values()].filter(value => value.bot);
              }
              // Pending SDK setup already owns a reservation. Count it even
              // before createBot registers a Session, including this opening.
              if (owned.length + pendingCount() > botActiveLaneLimit) throw new Error('Companion native lane capacity is occupied by active tasks.');
            });
            // Plugin setup is independent across lanes. A stuck third-party
            // setup keeps its own reservation, not every subsequent opening.
            opening = admission.then(() => createBot({ ...input, selection }));
            botOpenings.set(input.sessionId, opening);
            botOpeningAdmission = admission.then(() => undefined, () => undefined);
          }
          try { record = await opening; } finally { if (botOpenings.get(input.sessionId) === opening) botOpenings.delete(input.sessionId); }
          if (!record.bot || record.bot.laneId !== input.laneId || record.bot.role !== input.role || path.resolve(record.cwd) !== path.resolve(input.cwd))
            throw new Error('Companion Session ownership differs.');
        } else {
          if (record.status === 'running') {
            if (record.bot.eventId !== input.eventId) throw new Error('The companion lane has an active turn.');
            record.bot.callback = input.callback; record.bot.audience = input.audience;
            record.bot.checkRetiredSessions ||= input.checkRetiredSessions;
            json(response, { sessionId: record.id, cursor: record.next - 1 }); return;
          }
          if (record.admissions || record.botMutationActive) throw new Error('The companion lane has an active maintenance admission.');
          if (nativeSessionBusy(ctx, record.agent)) throw new Error('Companion lane is busy.');
          // The same topic can move between text and video. Stage tools are
          // refreshed at the idle boundary alongside the attached apps.
          const changingMemoryScope = record.bot.memoryRestricted || input.memoryRestricted;
          if (JSON.stringify(record.bot.tools) !== JSON.stringify(input.tools) ||
              JSON.stringify(fixedWorkerTools(record.bot.workerTools, changingMemoryScope)) !== JSON.stringify(fixedWorkerTools(input.workerTools, changingMemoryScope)))
            throw new Error('Companion tool selection changed; create a new lane epoch.');
          // Newer native loops freeze model identity before agent/request.
          // A cold suspend may have attached with the inert cancel-only model;
          // select the real model before resuming that same native Session.
          // Inspection/stop must not persist a dummy model selection into a
          // real Session, or trigger model-switch compaction during resume.
          record.admissions++;
          try {
            await record.agent.runMaintenance(async () => {
              // A suspended event can lose the race to its normal settle().
              // Its next admission must restore reads through the current host.
              diaryFrames.delete(record.id);
              if (record.callbackOwner) {
                record.callbackOwner.cooperationChildren?.delete(record.id);
                record.callbackOwner = undefined;
                record.bot.laneId = input.laneId;
              }
              record.bot.system = input.system; record.bot.callback = input.callback; record.bot.audience = input.audience;
              record.bot.gatewayEventId = input.gatewayEventId;
              record.bot.checkRetiredSessions ||= input.checkRetiredSessions;
              record.bot.memoryContext = input.memoryContext;
              record.bot.memoryRestricted = input.memoryRestricted;
              record.bot.workerTools = input.workerTools;
              record.bot.visibleWorkerTools = input.visibleWorkerTools;
              if (record.bot.role !== 'brain') refreshWorkerHostTools(record);
              if (record.policy.tools && record.bot.role !== 'brain') record.policy.tools = [...scopedWorkerTools, ...input.workerTools.map(tool => tool.name)];
              if (input.cancelIntent !== true) { record.bot.model = input.model; record.bot.selection = selection; record.agent.model?.select?.(selection); }
            });
          } catch (error) { if (/already has active work/.test(String(error?.message))) throw new Error('Companion lane is busy.', { cause: error }); throw error; }
          finally { record.admissions--; }
          record.lastUsed = Date.now();
        }
        if (input.workspaceTitle !== undefined) { await prepareBotWorkspace(ctx, record, input); record.workspace = await registerBotWorkspace(ctx, record, input); }
        json(response, { sessionId: record.id, cursor: record.next - 1,
          ...(record.workspace ? { workspace: botWorkspaceView(ctx.workspaceRegistry, record.id) } : {}) }); return;
      }
      if (request.method === 'POST' && url.pathname === '/bot/app-revoke') {
        const input = await body(request);
        if (typeof input.laneId !== 'string' || input.sessionId !== 'wlb-bot-' + createHash('sha256').update(input.laneId).digest('hex')
          || !Array.isArray(input.names) || input.names.length > applicationToolNames.size || input.names.some(name => !applicationToolNames.has(name))
          || typeof input.system !== 'string' || input.system.length > 96000) throw new Error('Invalid application revocation.');
        const record = sessions.get(input.sessionId);
        if (record?.bot) {
          if (record.bot.laneId !== input.laneId) throw new Error('Application revocation lane changed.');
          if (input.tools !== undefined) {
            if (!Array.isArray(input.tools) || input.tools.length > 64 || input.tools.some(tool =>
                !tool || !applicationToolNames.has(tool.name) && tool.name !== 'companion_guide' ||
                typeof tool.description !== 'string' || tool.parameters?.type !== 'object')) throw Error('Invalid application catalog.');
            const fixed = (record.bot.workerTools ?? []).filter(tool => !applicationToolNames.has(tool.name) && tool.name !== 'companion_guide');
            record.bot.workerTools = [...fixed,...input.tools.filter(tool => !input.names.includes(tool.name))];
          } else record.bot.workerTools = (record.bot.workerTools ?? []).filter(tool => !input.names.includes(tool.name));
          record.bot.system = input.system;
          refreshWorkerHostTools(record);
        }
        json(response, { revoked: true }); return;
      }
      const botMatch = /^\/bot\/lanes\/([A-Za-z0-9_-]+)\/(turn|cancel|input|archive|compact)$/.exec(url.pathname);
      if (request.method === 'POST' && botMatch) {
        if (botMatch[2] === 'turn') await botCancelChecks.get(botMatch[1]);
        const record = sessions.get(botMatch[1]), input = await body(request, botMatch[2] === 'turn' ? 7 * 1024 * 1024 : undefined);
        if (!record && botMatch[2] === 'archive') { json(response, { archived: true }); return; }
        if (!record?.bot) throw new Error('Unknown companion lane event.');
        if (stoppingSessions.has(record.id) || sessions.get(record.id) !== record) throw Error('Native Session is stopping.');
        const previous = record.botMutation ?? Promise.resolve();
        let release;
        record.botMutation = new Promise(resolve => { release = resolve; });
        await previous; record.botMutationActive = true;
        try {
        if (record.finishing) await record.finishing;
        if (botMatch[2] === 'archive') {
          if (!record.bot || record.status === 'running' || record.admissions || record.agent.status !== 'idle'
            || record.agent.inbox.nextTurn.length || record.agent.inbox.nextStep.length) throw new Error('Archive requires an idle completed companion lane.');
          await stopWorkerBackground(record, true, false);
          await ctx.sessions.flush(record.agent.session); await record.handle.dispose();
          for (const client of record.clients) client.end(); sessions.delete(record.id); forgetWorkerOwners(record);
          json(response, { archived: true }); return;
        }
        if (!record?.bot || typeof input.eventId !== 'string' || !input.eventId.length || input.eventId.length > 300) throw new Error('Unknown companion lane event.');
        if(botMatch[2]==='compact'){
          if(typeof input.requestId!=='string'||!input.requestId.length||input.requestId.length>160)throw Error('Invalid compaction request.');
          json(response,await compactBotTopic(record,input.requestId,{read:key=>botReadReceipt(record,key),write:value=>botWriteReceipt(record,value),flush:session=>ctx.sessions.flush(session),findCommand:agent=>agent.ctx.get('commands')?.find(agent,'compact')}));return;
        }
        if (botMatch[2] === 'input') {
          if (typeof input.messageId !== 'string'
            || !input.messageId.length || input.messageId.length > 300 || typeof input.text !== 'string' || !input.text.trim()
            || input.text.length > maxContextChars || !['queue', 'steer'].includes(input.mode)) throw new Error('Invalid task guidance.');
          const {freezeMessage}=await import('@deepseek-ai/dsh-llm');
          json(response,await deliverBotGuidance(record,input,{read:key=>botReadReceipt(record,key),write:value=>botWriteReceipt(record,value),flush:session=>ctx.sessions.flush(session),freezeMessage}));return;
        }
        if (botMatch[2] === 'cancel') {
          const prior = await botReadReceipt(record, input.eventId);
          if (prior?.status === 'complete') {
            if (!completedBotTurn(prior, input.eventId, record.id)) throw new Error('Native receipt belongs to another turn.');
            // A delayed stop for a completed turn must never cancel the
            // next turn (or an independent turn opened in the workbench).
            if (record.bot.eventId !== input.eventId || record.agent.status !== 'idle') {
              json(response, { accepted: true, result: prior.result }); return;
            }
            if (record.bot.role === 'worker') await stopWorkerBackground(record, false);
            if (Number.isSafeInteger(prior.result.outputCheckpoint) && input.suspend !== true) {
              const result = { ...prior.result, status: 'cancelled', error: undefined, outputCheckpoint: undefined };
              await botWriteReceipt(record, { eventId: input.eventId, status: 'complete', result });
              record.status = 'cancelled'; record.cancelled = true; record.outputCheckpoint = undefined;
              json(response, { accepted: true, result }); return;
            }
            json(response, { accepted: true, result: prior.result }); return;
          }
          if (prior?.status === 'not-admitted') { json(response, { accepted: false, absent: true }); return; }
          // The explicit cancellation/restart path alone may scan history.
          // Warm message admission never re-loads the native log.
          const events = record.agent.session.snapshotEvents(), messageId = 'worldlinebox-bot:' + input.eventId;
          const start = events.findIndex(event => event.type === 'user/message' && event.data.id === messageId);
          const inbox = record.bot.cancelHadInbox || [...record.agent.inbox.nextTurn, ...record.agent.inbox.nextStep].some(message => message.id === messageId);
          const pendingFile = path.join(receiptDirectory(record), record.id + '-pending.json');
          let pending;
          try { pending = JSON.parse(await readFile(pendingFile, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
          if (start < 0 && !inbox && !prior) {
            if (input.suspend === true) {
              await ctx.sessions.flush(record.agent.session);
              await botWriteReceipt(record, { eventId: input.eventId, status: 'paused', admitted: false });
              json(response, { accepted: true, paused: true, sessionId: record.id, eventId: input.eventId }); return;
            }
            if (pending?.eventId === input.eventId) await rm(pendingFile, { force: true });
            await botWriteReceipt(record, { eventId: input.eventId, status: 'not-admitted' });
            json(response, { accepted: false, absent: true }); return;
          }
          // An accepted receipt proves that the original inbox insertion was
          // flushed. The driver may have claimed it before user/message is
          // emitted; stopping that native activity is still authoritative.
          if (record.status === 'running' && record.bot.eventId !== input.eventId) throw new Error('The companion lane has an active turn for another event.');
          record.bot.eventId = input.eventId;
          record.cancelled = input.suspend !== true;
          record.bot.suspended = input.suspend === true;
          if (record.bot.role === 'worker') await stopWorkerBackground(record, input.suspend === true);
          else if (record.status === 'running') await ctx.sessionController.cancel({ sessionId: record.id }, new AbortController().signal);
          await record.agent.whenIdle();
          while (await waitForNativeSubagents(ctx.get('subagents'), record.agent)) await record.agent.whenIdle();
          await ctx.sessions.flush(record.agent.session);
          if (record.bot.suspended) {
            record.status = 'idle'; await botWriteReceipt(record, { eventId: input.eventId, status: 'accepted', suspended: true });
            json(response, { accepted: true, paused: true, sessionId: record.id, eventId: input.eventId }); return;
          }
          let text = record.text, end;
          if (start >= 0) for (const event of record.agent.session.snapshotEvents().slice(start + 1)) {
            if (event.type === 'user/message' && event.data.source.kind === 'worldlinebox-bot') break;
            if (event.type === 'assistant/message') text = textOf(event.data.message);
            if (event.type === 'turn/end') end = event;
          }
          if (record.bot.role === 'worker') text = await workerOutput(record, input.eventId);
          const reason = end?.data.reason.kind;
          const status = record.bot.role === 'worker' && record.cancelled ? 'cancelled'
            : reason === 'completed' ? 'succeeded' : !reason || ['aborted', 'interrupted'].includes(reason) ? 'cancelled' : 'failed';
          const inputContextCommitted = record.agent.session.snapshotEvents().some(event => event.type === 'user/message' && event.data.id === messageId);
          const result = { eventId: input.eventId, sessionId: record.id, status, text, artifacts: record.artifacts, inputContextCommitted,
            ...(status === 'failed' ? { error: record.lastError || 'Native companion turn failed.' } : {}) };
          await botWriteReceipt(record, { eventId: input.eventId, status: 'complete', result });
          if (pending?.eventId === input.eventId) await rm(pendingFile, { force: true });
          record.status = status; json(response, { accepted: true, result }); return;
        }
        if (typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > modelContextChars(record.bot.model)) throw new Error('Invalid companion message.');
        const receipt = await botReadReceipt(record, input.eventId);
        if(input.continueAfterSeq!==undefined){
          const {freezeMessage}=await import('@deepseek-ai/dsh-llm');record.admissions++;
          try{json(response,await continueBotOutput(record,input,{read:eventId=>botReadReceipt(record,eventId),write:value=>botWriteReceipt(record,value),flush:session=>ctx.sessions.flush(session),freezeMessage,restoreExperience}));}
          finally{record.admissions--;void settle(record);}return;
        }
        if (receipt?.status === 'complete') {
          if (!completedBotTurn(receipt, input.eventId, record.id)) throw new Error('Native receipt belongs to another turn.');
          json(response, { accepted: true, result: receipt.result }); return;
        }
        if (receipt?.status === 'not-admitted') throw new Error('The native event was cancelled before admission.');
        const images = input.observationImages ?? (input.observationImage ? [input.observationImage] : []);
        if (!validObservationImages(images) || (!diaryLane(record.bot) && images.length > 6)) throw Error('Invalid companion observation images.');
        const transient = diaryLane(record.bot) || input.ephemeralObservation === true;
        // DSH coalesces adjacent text parts. Use a single exact anchor so
        // the image projection still matches after native normalization.
        const question = transient && images.length && record.bot.role === 'worker' && typeof input.cameraQuestion === 'string'
          ? '【手机镜头提问】' + input.cameraQuestion.slice(0, 64000) : '';
        const marker = transient ? '[worldlinebox-diary-frame:' + record.id + ':' + input.eventId + question + ']' : '';
        if (record.status === 'running') {
          if (record.bot.eventId !== input.eventId) throw new Error('Companion lane is busy.');
          void settle(record);
          json(response, { accepted: true }); return;
        }
        if (record.admissions) throw new Error('The companion lane has an active maintenance admission.');
        if (nativeSessionBusy(ctx, record.agent)) throw new Error('Companion lane is busy.');
        const pendingFile = path.join(receiptDirectory(record), record.id + '-pending.json');
        let pending;
        try { pending = JSON.parse(await readFile(pendingFile, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (pending && pending.eventId !== input.eventId) {
          const prior = typeof pending.eventId === 'string' && await botReadReceipt(record, pending.eventId);
          if (!completedBotTurn(prior, pending.eventId, record.id)) throw new Error('Companion lane has an unresolved delivery.');
          await rm(pendingFile, { force: true }); pending = undefined;
        }
        const attachFrames = () => {
          if (transient) diaryFrames.set(record.id, { marker, text: input.prompt, eventId: input.eventId, images });
        };
        if (receipt || pending) {
          // This scan happens only while reconciling the one crash-window
          // event. Warm admissions use indexed receipt files, not full history.
          const messageId = 'worldlinebox-bot:' + input.eventId;
          const events = record.agent.session.snapshotEvents();
          const start = events.findIndex(event => event.type === 'user/message' && event.data.id === messageId);
          const queued = [...record.agent.inbox.nextTurn, ...record.agent.inbox.nextStep].some(message => message.id === messageId);
          if (start >= 0) {
            let text = '', end;
            for (const event of events.slice(start + 1)) {
              if (event.type === 'user/message' && event.data.source.kind === 'worldlinebox-bot') break;
              if (event.type === 'assistant/message') text = textOf(event.data.message);
              if (event.type === 'turn/end') end = event;
            }
            if (end?.data.reason.kind === 'completed' && record.bot.role !== 'worker') {
              const result = { text, sessionId: record.id, eventId: input.eventId, status: end.data.reason.kind === 'completed' ? 'succeeded' : 'failed', artifacts: record.artifacts, inputContextCommitted: true };
              await botWriteReceipt(record, { eventId: input.eventId, status: 'complete', result });
              await rm(pendingFile, { force: true }); json(response, { accepted: true, result }); return;
            }
          }
          if (start >= 0 || queued) {
            record.bot.inputContextCommitted = start >= 0;
            const recoveries = (receipt?.recoveries ?? 0) + 1;
            const { freezeMessage } = await import('@deepseek-ai/dsh-llm');
            attachFrames();
            if (start >= 0) await restoreExperience(record, input.eventId, events.slice(start + 1));
            if (start >= 0 && diaryLane(record.bot) && record.bot.tools.some(tool => tool.name === 'presence_records')) {
              // Hydrate the most recent selected page through the new lease. Never
              // persist its pixels, or replay an unrelated/mutating tool call.
              const history = events.slice(start + 1);
              const lastPage = history.findLast(event => event.type === 'tool/result' && !event.data.message.isError &&
                textOf(event.data.message).includes('[worldlinebox-diary-page:' + record.id + ':' + event.data.message.toolCallId + ']'));
              const call = lastPage && history.find(event => event.type === 'tool/call' && event.data.name === 'presence_records' &&
                event.data.callId === lastPage.data.message.toolCallId);
              const args = typeof call?.data.arguments === 'string' ? JSON.parse(call.data.arguments) : call?.data.arguments;
              if (args?.operation === 'read') {
                const result = await workerCallback(record, 'presence_records', args, call.data.callId, AbortSignal.timeout(120000));
                diaryPageResult(record, call.data.callId, result, diaryFrames);
              }
            }
            record.bot.eventId = input.eventId; record.bot.suspended = false; record.status = 'running'; record.text = ''; record.reason = undefined; record.cancelled = false;
            record.revision++; record.admissions++;
            try {
              // Native resume closes an interrupted turn with durable closers.
              // Continue from its recorded history, never re-enqueue the user
              // input or assume an unacknowledged external effect failed.
              record.agent.followup(freezeMessage({ id: 'worldlinebox-bot-recovery:' + input.eventId + ':' + recoveries, role: 'user',
                source: { kind: 'worldlinebox-bot-recovery', form: 'notice', summary: '恢复中断的伙伴任务', ...(record.bot.audience ? { worldlineboxAudience: record.bot.audience } : {}) }, content: [{ type: 'text', text:
                  '宿主恢复事件 ' + input.eventId + '。继续处理历史中的原始请求；不要把本恢复通知当成新的用户任务。保留已经完成的工具和交付，不重复创建已有任务。对于缺失回执的外部操作，先检查真实状态，无法确认时报告需要核实，不得盲重试或声称已完成。' }, ...continuationMessage(input)] }));
              await ctx.sessions.flush(record.agent.session);
              await botWriteReceipt(record, { eventId: input.eventId, status: 'accepted', recoveries,
                }); await rm(pendingFile, { force: true });
              json(response, { accepted: true });
            } finally { record.admissions--; void settle(record); }
            return;
          }
        }
        const { freezeMessage } = await import('@deepseek-ai/dsh-llm');
        const content = [{ type: 'text', text: transient ? marker : input.prompt }, ...continuationMessage(input)];
        if (images.length && !transient) {
          const { admitEncodedImages } = await import('@deepseek-ai/dsh-attachment');
          const attachments = await admitEncodedImages(ctx.get('attachments'), images.map(image => ({ mediaType: 'image/jpeg', data: image.data, name: image.name })));
          for (const attachment of attachments) content.push({ type: 'image', attachment });
        }
        await botAtomicJson(pendingFile, { eventId: input.eventId });
        record.bot.eventId = input.eventId; record.bot.continuedFrom = undefined; record.bot.suspended = false; record.bot.inputContextCommitted = false; record.text = ''; record.reason = undefined; record.lastError = undefined; record.artifacts = []; record.outputCheckpoint = undefined;
        record.revision++; record.status = 'running'; record.cancelled = false; record.admissions++;
        try {
          attachFrames();
          record.agent.followup(freezeMessage({ id: 'worldlinebox-bot:' + input.eventId, role: 'user',
            content, source: { kind: 'worldlinebox-bot', form: 'relay', ...(images.length ? { summary: '陪伴观察' } : {}), ...(record.bot.audience ? { worldlineboxAudience: record.bot.audience } : {}) } }));
          await ctx.sessions.flush(record.agent.session);
          await botWriteReceipt(record, { eventId: input.eventId, status: 'accepted' });
          await rm(pendingFile, { force: true });
          json(response, { accepted: true });
        } finally { record.admissions--; void settle(record); }
        return;
        } finally { record.botMutationActive = false; release(); }
      }
      if (request.method === 'POST' && url.pathname === '/capabilities') {
        const input = await body(request);
        const selected = input.companion === true ? await ensureBotPreset() : undefined;
        const preset = selected?.id ?? input.preset ?? ctx.agentPresets.defaultId;
        // A new declaration gets its own never-prompted discovery Session.
        // This also works on native releases without turnBoundaryOf/select:
        // a previous discovery Session is never guessed blank or recomposed.
        const record = selected ? await registeredPreset.use(async actual => {
          const record = await createDiscovery({ sessionId: input.sessionId + '-' + preset + '-' + actual.revision.slice(0, 16), cwd: input.cwd, preset: actual.id });
          record.companionCatalog = true; record.presetRevision = actual.revision;
          return record;
        }) : await createDiscovery({ sessionId: input.sessionId + '-' + preset, cwd: input.cwd, preset });
        json(response, await capabilities(record, input.query)); return;
      }
      if (request.method === 'POST' && url.pathname === '/account/status') {
        await body(request);
        // AccountView also contains private URLs. Only expose a normalized state.
        let state;
        try { state = await ctx.get('deepseekAccount')?.getState(); }
        catch { json(response, { status: 'unavailable' }); return; }
        const phase = state?.attempt?.phase;
        const status = state?.status === 'credential-stored' ? 'credential-stored'
          : state?.status !== 'signed-out' ? 'unavailable'
          : ['initializing', 'waiting-browser', 'exchanging', 'committing', 'failed', 'cancelled', 'expired'].includes(phase)
            ? phase : 'signed-out';
        json(response, { status }); return;
      }
      if (request.method === 'POST' && url.pathname === '/plugins/page') {
        const input = await body(request), control = new AbortController();
        const disconnected = () => { if (!response.writableEnded) control.abort(); };
        response.once('close', disconnected);
        pluginMutations++;
        try { json(response, await managePluginPage(ctx, input, control.signal)); }
        finally { pluginMutations--; response.removeListener('close', disconnected); }
        return;
      }
      if (request.method === 'POST' && url.pathname === '/plugins') {
        const input = await body(request), manager = ctx.get('pluginManager');
        if (!manager) throw new Error('This native profile has no plugin manager.');
        const requestId = randomUUID();
        const disconnected = () => { if (!response.writableEnded && input.action === 'add') void manager.cancelInstall(requestId).catch(() => undefined); };
        response.once('close', disconnected);
        pluginMutations++;
        try {
          const value = input.action === 'add' ? await manager.installBundle(input.spec, { requestId })
            : input.action === 'remove' ? await manager.removeBundle(input.spec)
            : input.action === 'toggle' ? await manager.setBundleEnabled(input.spec, input.enabled) : await manager.listBundles();
          json(response, value); return;
        } finally { pluginMutations--; response.removeListener('close', disconnected); }
      }
      const match = /^\/sessions\/([A-Za-z0-9_-]+)\/(events|capabilities)$/.exec(url.pathname);
      const record = match && sessions.get(match[1]);
      if (!record) { json(response, { error: 'Unknown native Session' }, 404); return; }
      // An installed plugin can already be visible in discovery while an
      // existing worker is still bound to the earlier preset. Inspect that
      // worker only. Never create, restore or rebind a session to answer.
      if (request.method === 'GET' && match[2] === 'capabilities' && record.bot?.role === 'worker') {
        const { tools, effective, scope } = await capabilities(record);
        json(response, { tools: tools.map(({ name }) => ({ name })), effective, scope }); return;
      }
      if (request.method === 'GET' && match[2] === 'events') {
        const after = Number(url.searchParams.get('after') ?? -1);
        if (!Number.isSafeInteger(after) || after < -1 || record.events[0]?.sequence > after + 1) throw new Error('Native event stream cursor is unavailable.');
        const eventId = url.searchParams.get('eventId');
        const ownsTurn = () => sessions.get(record.id) === record && record.bot?.eventId === eventId && record.status === 'running';
        response.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store', 'x-wlb-heartbeat': '1' });
        response.flushHeaders();
        for (const event of record.events) if (event.sequence > after) response.write(JSON.stringify(event) + '\n');
        // The turn may have finished between admission and stream subscription.
        // Closing an obsolete stream makes the client reconcile its exact receipt.
        if (eventId && !ownsTurn()) { response.end(); return; }
        record.openingUntil = undefined; record.clients.add(response); clients.add(response);
        const heartbeat = setInterval(() => {
          if (response.destroyed) return;
          if (eventId && !ownsTurn()) { response.end(); return; }
          if (eventId && !record.waiting && !record.admissions && !record.botMutationActive) void settle(record);
          response.write('\n');
        }, 15000);
        heartbeat.unref();
        response.on('close', () => { clearInterval(heartbeat); record.clients.delete(response); clients.delete(response); }); return;
      }
      json(response, { error: 'Unknown bridge operation' }, 404);
    })().catch(error => {
      if (!response.headersSent) json(response, { error: String(error?.message ?? error) }, 500);
      else response.destroy();
    });
  });
  ctx.effect(() => async () => {
    closing = true;
    await Promise.allSettled([...sessions.values()].filter(record => record.bot).map(async record => {
      await stopWorkerBackground(record, true, false); await record.handle.dispose();
    }));
    if (botProvider) (await botProvider).close();

    for (const record of sessions.values()) for (const dispose of record.disposers) dispose();
    for (const client of clients) client.end();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  // Readiness follows native Loader settlement; listening alone is insufficient.
  void ctx.loader.await().then(() => process.stdout.write(`WORLDLINEBOX_DSH_BRIDGE_READY ${address.port}\n`));
}
