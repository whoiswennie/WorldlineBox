import { computerCommand, type PersonalComputer } from './companion-computer';
import type { LinkedContact } from './computer-link';
import { portraitCropSchema, portraitDraftSchema, portraitSourceSchema, type PortraitDraft } from './companion-portrait';
import { z } from 'zod';
import { riverFixInput } from './companion-river-fix';
import { growthFilter, type GrowthPage } from './companion-growth';
import { contactGroupName, type BotContactGroup, type BotRelationships } from './companion-relationships';
export type { BotContactGroup, BotRelationship, BotRelationships } from './companion-relationships';
import { scheduleCommand, type CompanionScheduleState } from './companion-schedule';
import type { BrowserPageContext } from './browser-page-context';
import { approvalModeSchema, type ApprovalMode, type DshApproval } from './dsh-approval';
import { boxAppearanceResult, type BoxAppearance } from './box-appearance';
import { botAppIdSchema, type BotAppId, type BotAppConnection } from './companion-apps';
import type { BotAppStep } from './companion-app-workbench';
import type { VideoShare } from './bilibili';
import type { MusicShare } from './music';
import type {BotDshContextTimeline, BotTopicContext} from './companion-native-context';
import { botWorldCommandSchema, type BotWorldSnapshot } from './companion-bot-world';
import type { BotTaskAttention, BotTaskPendingEffect } from './companion-bot-task';
import type { BotPresenceResume, BotMediaRef } from './companion-bot-media';
import { botMemoryMaintenanceSchemas } from './companion-bot-maintenance';
import type { BotBrainContextSummary } from './companion-bot-context';
import { workRequest, workAction, type TopicWork, type WorkOptions } from './topic-work';
import type { BotChatRuntime, BotNativeTopic } from './companion-bot-topics';
import type { BotCallCue, BotCallModel, BotCallStage } from './companion-call';
import type { BotPushToTalkEvent } from './companion-push-to-talk';
export type { BotBrainContextSummary, BotBrainRequestMetrics } from './companion-bot-context';

export const BOT_CHANNEL = 'companion-bot:request';
export const BOT_EVENT_CHANNEL = 'companion-bot:event';
export const BOT_SPEECH_CHANNEL = 'companion-bot:speech';
export const BOT_SPEECH_EVENT_CHANNEL = 'companion-bot:speech-event';
const id = z.string().min(1).max(160);
const experiencePosition = z.strictObject({
  at: z.number().int(), kind: z.enum(['screen','motion','clip','audio','journal','message']),
  publication: z.number().int().nonnegative(), id, batchId: z.string().max(160),
});
export const BOT_GROUP_MEMBER_LIMIT = 64;
export const BOT_WORKER_CONCURRENCY_DEFAULT = 5;
export const BOT_WORKER_CONCURRENCY_MIN = 1;
export const BOT_WORKER_CONCURRENCY_MAX = 32;
export const botWorkerConcurrencySchema = z.number().int().min(BOT_WORKER_CONCURRENCY_MIN).max(BOT_WORKER_CONCURRENCY_MAX);
export const characterProfileSchema = z.strictObject({
  kind:z.enum(['original','existing']),
  summary:z.string().trim().min(1).max(800),
  work:z.string().trim().min(1).max(180).optional(),
  referenceUrl:z.httpUrl().max(2000).optional(),
}).refine(profile => profile.kind === 'original' || !!profile.work, {message:'已有作品角色需要填写作品名。'});
export type CharacterProfile = z.infer<typeof characterProfileSchema>;
export interface BotCompanion { linked?: LinkedContact; profile?:CharacterProfile; createdBy?:string; id: string; name: string; persona: string; createdAt: string; activePersonaId?: string; enabled?: boolean; workerConcurrency?: number; avatar?: string }
export const BOT_PERSONA_TEMPLATE_LIMIT = 64;
export interface BotPersonaTemplateSummary {
  id: string; name: string; builtin: boolean; isDefault: boolean; modified: boolean; charCount: number; updatedAt: string;
}
export interface BotPersonaTemplate extends BotPersonaTemplateSummary { prompt: string }
export interface BotPersonaTemplateList { items: BotPersonaTemplateSummary[]; activeId: string; limit: number }
export type BotParticipationMode = 'automatic' | 'all' | 'mentions';
export type BotHistoryFilter = 'all' | 'media' | 'stickers' | 'files' | 'links';
export interface BotReplyTiming { elapsedMs: number; queueMs?: number; prepareMs?: number; firstTextMs?: number; modelMs?: number; finishMs?: number }
export interface BotReplyProgress {
  phase: 'queued' | 'memory-starting' | 'memory-verifying' | 'memory-indexing' | 'recalling-memory' | 'preparing-context' | 'compacting-context' | 'waiting-runtime' | 'waiting-model' | 'using-tool' | 'generating' | 'retrying' | 'reconciling' | 'waiting-answer' | 'waiting-approval';
  toolName?: string; detail?: string;
  /** Short user-facing description and step number, projected from native execution. */
  activity?: { step?: number; summary?: string };
}
export interface BotGroupAnnouncement { text: string; updatedAt: string }
export interface BotTaskFollowupReceipt {
  taskId: string; title?: string;
  state: 'queued' | 'delivered' | 'needs-attention' | 'failed' | 'cancelled';
}
export interface BotConversation { id: string; title: string; kind: 'direct' | 'group' | 'world' | 'peer'; memberIds: string[]; createdAt: string; pinned?: boolean; archived?: boolean; participationMode?: BotParticipationMode; peerConversation?: boolean; userRole?: 'observer'; ownerId?:'user';dissolvedAt?:string; announcement?: BotGroupAnnouncement }
/** Native DSH execution events belong to one reply in its selected topic Session. */
export interface BotExecution {
  sessionId?: string;
  phase?: string;
  status: 'running' | 'succeeded' | 'failed' | 'cancelled';
  question?: { id: string; text: string };
  continuation?: { checkpoint: number };
  /** Explicit user interruption; only a durable native stop makes it resumable. */
  interruption?: { state: 'stopping' | 'ready' };
  /** A terminal native turn can be followed up from the original user request. */
  followup?: 'available' | 'context-changed' | 'topic-advanced' | 'new-instruction' | 'continued' | 'unavailable';
  steps: BotExecutionStep[];
}
export interface BotExecutionStep {
  id: string; type: string; summary?: string; text?: string; output?: string; toolName?: string; status?: string; at: string;
  stage?: string; sequence?: number; streamId?: string; callId?: string; nativeSessionId?: string; nativeTurn?: number; nativeStep?: number;
  textMode?: 'delta' | 'snapshot'; outputState?: 'draft' | 'committed' | 'abandoned';
  streamGeneration?: string; updatedAt?: string;
}
export interface BotMessageOrigin { id: string; kind: 'mobile' | 'router'; label: string }
export interface BotMessageQuote { id: string; senderName: string; excerpt: string }
/** Public chat events only. The same ID pairs a prompt with its response. */
export type BotTurnEntry =
  | { kind: 'part'; id: string }
  | { kind: 'question' | 'answer'; id: string; text: string }
  | { kind: 'approval'; id: string; tool?: string; action?: DshApproval['action']; subject?: string; instance?: string; nativeIntent?: 'plan' | 'reply' }
  | { kind: 'decision'; id: string; via?: ApprovalMode; outcome: 'allowed' | 'declined' | 'resolved' | 'cancelled' };
export type BotTurnEvent = BotTurnEntry & { at: string; afterSequence: number };
export type BotApprovalEntry = Extract<BotTurnEntry, { kind: 'approval' | 'decision' }>;
export interface BotMessage {
  appSteps?: BotAppStep[];
  work?: TopicWork;
  deviceDelivery?: 'pending' | 'received' | 'unconfirmed';
  origin?: BotMessageOrigin;
  quote?: BotMessageQuote;
  apps?: BotAppId[];
  browserContext?: BrowserPageContext;
  id: string; eventId: string; conversationId: string; senderId: string; senderName: string;
  content: string; sequence: number; status: 'queued' | 'running' | 'sent' | 'failed' | 'cancelled'; createdAt: string; error?: string;
  attachments?: BotMediaRef[];
  timing?: BotReplyTiming;
  /** Latest accepted steering input for this reply. Never use this as a pagination cursor. */
  guidedAfter?: { sequence: number; at: string };
  guidance?: boolean;
  guidancePending?: boolean;
  turnEvents?: BotTurnEvent[];
  progress?: BotReplyProgress;
  execution?: BotExecution;
  topic?: { id:string;title:string };
  parts?:BotReplyPart[];
  taskFollowup?: BotTaskFollowupReceipt;
  taskNotice?: { taskId: string; kind: 'task_done' | 'task_progress'; replyMessageId?: string; companionId?: string; companionName?: string; title?: string; status?: string };
}
export interface BotReplyPart { id:string;kind:'text'|'media'|'music'|'video';sequence:number;text?:string;attachments?:BotMediaRef[];publicationId?:string; presentation?: BotCallCue; music?: MusicShare; video?: VideoShare }
export interface BotNativeReplyOutput {id:string;sequence:number;text?:string;files?:Array<{path:string;description?:string}>}
export interface BotTaskProgress { phase: string; detail?: string; updatedAt?: string; toolName?: string }
export interface BotTask { id: string; conversationId: string; companionId: string; companionName?: string; goal: string; status: string; summary?: string; summaryIsPreview?: boolean; error?: string;
  title?: string; createdAt?: string; startedAt?: string; updatedAt?: string; sessionId?: string; progress?: BotTaskProgress; cancelRequested?: boolean; stopRequestedAt?: string; continuationAvailable?: boolean;
  pauseRequested?: boolean; pauseRequestedAt?: string; pausedAt?: string; pauseOrigin?: 'user' | 'router'; followupAvailable?: boolean; humanStopped?: boolean;
  /** Completed execution intervals; paused and stopped time never accumulates. */
  elapsedMs?: number; timerStartedAt?: string;
  /** A real, unanswered Worker question; directory cards do not carry its full body. */
  waitingForAnswer?: boolean;
  report?: { state: 'progress' | 'waiting' | 'ready' | 'blocked' | 'failed' | 'dropped'; summary: string; verification: string[]; receivedAt: string };
  executionTurn?: { status: string; receivedAt: string };
  activity?: Array<BotTaskProgress & { id: string; createdAt: string }>;
  diagnostic?: { attempts: number; stage?: string; message: string };
  attention?: BotTaskAttention; pendingEffects?: BotTaskPendingEffect[]; outputs?: BotTaskOutput[] }
export interface BotTaskPage { items: BotTask[]; total: number; page: number; limit: number; activeCount: number; queuedCount: number; finishedCount?: number }
export interface BotTaskSummary { items: BotTask[]; activeCount: number; queuedCount: number }
export interface BotTaskOutput { messageId: string; attachmentIds: string[]; relativePath?: string }
export interface BotCompanionPresenceCounts { activeTasks: number; queued: number; running: number; waiting: number; stopping: number; blocked: number; paused?: number; replying: number; pendingMessages: number }
export interface BotCompanionPresenceEvent {
  id: string; sequence: number; kind: 'task-started' | 'task-completed' | 'task-needs-attention' | 'task-failed';
  taskId: string; conversationId: string; title: string; status: string; occurredAt: string;
}
export interface BotCompanionPresence {
  status: 'needs-attention' | 'error' | 'waiting' | 'working' | 'replying' | 'idle' | 'unconfigured';
  counts: BotCompanionPresenceCounts; updatedAt: string;
  /** Recent failure color expires; a past terminal failure is not permanent presence. */
  expiresAt?: string;
  activity?: { taskId: string; conversationId: string; title: string; phase: string; updatedAt: string };
  lastEvent?: BotCompanionPresenceEvent;
  events?: BotCompanionPresenceEvent[];
}
export interface BotRuntimeStatus {
  engine: 'dsh-native'; memory: 'vcp-memory'; embedding: string; activeLanes: number;
  ready: boolean; detail?: string; dataRoot: string;
  modelContext?: { window: number; source: 'explicit' | 'metadata' | 'official-default' | 'unknown'; estimate: 'utf8-byte-upper-bound' };
}
export interface BotDataCleanup {
  id: string; companionId: string; status: 'pending' | 'running' | 'retrying' | 'completed';
  phase: 'stopping' | 'planning' | 'memory' | 'records' | 'attachments' | 'completed';
  removed: number; createdAt: string; completedAt?: string; error?: string;
}
export interface BotConversationActivity { messageId: string; sequence: number; senderId?: string; senderName: string; preview: string; updatedAt: string }
export interface BotPendingQuestion {
  id: string; text: string; conversationId: string; companionId: string; messageId: string;
}
/** Live, actionable requests for the user. Never part of a model prompt. */
export interface BotPendingAction extends BotPendingQuestion {
  kind: 'question' | 'approval'; sequence: number;
  scope?: 'application' | 'system-input';
  nativeIntent?: 'plan' | 'reply';
}
export interface BotChatTurn {
  conversationId: string; companionId: string; state: 'running' | 'queued'; topicId?: string;
  replyId: string; sourceId: string; sourceSequence: number; createdAt?: string; preview: string;
  progress?: Pick<BotReplyProgress, 'phase' | 'toolName'> & { step?: number };
}
export interface BotMemoryApproval {
  id: string; jobId: string; candidateId: string; candidatePosition?: number;
  conversationId: string; companionId: string; title: string; createdAt: string;
  kind: 'dream' | 'organize'; count: number;
}
export interface BotSnapshot {
  contactGroups?: BotContactGroup[];
  memoryApprovals?: BotMemoryApproval[];
  pendingActions?: BotPendingAction[];
  pendingQuestions?: BotPendingQuestion[];
  callDelivery?: { cursor: number; more: boolean; messageIds: string[] };
  transcriptTopicId?: string;
  desktopRead?: { conversationId: string; through: number };
  companions: BotCompanion[]; conversations: BotConversation[]; messages: BotMessage[]; tasks: BotTask[];
  presence?: Record<string, BotCompanionPresence>;
  conversationActivity?: Record<string, BotConversationActivity>;
  chatTurns?: BotChatTurn[];
  brainContexts?: Record<string, BotBrainContextSummary>;
  taskSummary?: BotTaskSummary;
  chatRuntime?: BotChatRuntime;
  activeWork?: TopicWork[];
  /** Recent work notes, including completed work, for the companion work notebook. */
  workDirectory?: TopicWork[];
  workTotal?: number;
  hasMore: boolean; runtime: BotRuntimeStatus;
}
export interface BotHistoryPage { items: BotMessage[]; hasMore: boolean; nextBefore?: number }
const observationEditTarget = {
  batchId: z.uuid(), id, kind: z.enum(['screen','motion','clip','message','audio']), revision: z.number().int().nonnegative(),
};
const observationEdit = z.discriminatedUnion('action', [
  z.strictObject({ ...observationEditTarget, action: z.literal('annotate'), text: z.string().trim().max(2000) }),
  z.strictObject({ ...observationEditTarget, action: z.literal('correct'), text: z.string().trim().max(2000) }),
  z.strictObject({ ...observationEditTarget, action: z.literal('include'), included: z.boolean() }),
  z.strictObject({ ...observationEditTarget, action: z.literal('delete') }),
]);
export type BotPresenceObservationEditInput = z.infer<typeof observationEdit>;
export const companionAvatarSchema = z.string().max(150000).regex(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/u);
const profilePicture = z.string().max(2796240).regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/u);
export const figureLabel = z.string().trim().min(1).max(40);
const publicFigures = z.strictObject({
  summary:z.string().trim().max(800), visual:z.string().trim().max(800),
  figures:z.array(z.strictObject({ label:figureLabel, image:profilePicture })).max(4), revision:z.string().length(64),
});
export type PublicFigures = z.infer<typeof publicFigures>;
export const profileName = z.string().trim().min(1).max(80);
export const userProfileFields = {
  // eslint-disable-next-line no-control-regex -- Exclude C0 control codes and DEL from visible names.
  name: profileName.regex(/^[^\x00-\x1f\x7f]+$/u).optional(),
  bio: z.string().trim().max(800).optional(),
};
export const profilePrompt = z.string().max(24000).refine(value => !value.includes('\0'));
export const defaultCustomPersona = '作为真诚可靠的长期伙伴与用户相处。';
export const appearancePatch = z.strictObject({
  scene: z.union([z.enum(['evening','plain']), z.string().max(4000000).regex(/^data:image\/(?:png|jpeg|webp|avif);base64,[A-Za-z0-9+/]+=*$/u)]).optional(),
  gazeEnabled: z.boolean().optional(), idleEnabled: z.boolean().optional(),
  expression:z.string().max(160).optional(), motion:z.string().max(160).optional(),
  bodyShape:z.number().min(0).max(1).optional(),
  pose:z.strictObject({headX:z.number().min(-1).max(1),headY:z.number().min(-1).max(1),headZ:z.number().min(-1).max(1),
    bodyX:z.number().min(-1).max(1),gazeX:z.number().min(-1).max(1),gazeY:z.number().min(-1).max(1),mouthOpen:z.number().min(0).max(1),
    mouthSmile:z.number().min(-1).max(1),eyeOpen:z.number().min(0).max(1.2)}).partial().optional(),
  framing:z.strictObject({fullBody:z.boolean(),scale:z.number().min(.4).max(3),x:z.number().min(-.4).max(.4),y:z.number().min(-.4).max(.4)}).optional(),
});
export const defaultCompanionAppearance = { scene:'evening', gazeEnabled:false, idleEnabled:true };
export type CompanionAppearance = z.infer<typeof appearancePatch>;
// These are the same typed card operations for both the desktop and companion tools.
export const workspaceParentSchema = z.string().trim().min(1).max(2000).refine(value=>!value.includes('\0'));
export const companionAccessFields = {
  approvalMode: approvalModeSchema.optional().describe('DSH 操作审批。ask 每次询问用户，agent 由模型独立审核，full 直接允许。默认 ask。'),
  workspaceParent: workspaceParentSchema.nullable().optional().describe('绝对路径。在这里创建独立子目录。与 workspacePath 二选一，null 恢复默认。'),
  workspacePath: workspaceParentSchema.nullable().optional().describe('直接使用此绝对路径作为工作区，不创建伙伴子目录。null 恢复默认。'),
};
export const companionCardSettings = [
  z.strictObject({type:z.literal('companion.workspace'),companionId:id,parent:companionAccessFields.workspaceParent, path:companionAccessFields.workspacePath}),
  z.strictObject({type:z.literal('companion.approval'),companionId:id,mode:approvalModeSchema.optional(),
    also:z.array(id).max(63).optional().describe('同时设置其他伙伴的 ID 列表，最多 63 位')}),
  z.strictObject({ type: z.literal('companion.call-performance'), companionId: id }),
  z.strictObject({ type: z.literal('companion.schedule'), companionId: z.string().min(1).max(160), command: scheduleCommand }),
  z.strictObject({ type: z.literal('companion.runtime'), companionId: id, operation: z.enum(['start', 'stop']) }),
  z.strictObject({ type: z.literal('companion.personas.list'), companionId: id }),
  z.strictObject({ type: z.literal('companion.personas.get'), companionId: id, id }),
  z.strictObject({ type: z.literal('companion.personas.save'), companionId: id, id: id.optional(), name: z.string().trim().min(1).max(80), prompt: z.string().min(1).max(24000).refine(value => !!value.trim() && !value.includes('\0')), activate: z.boolean().optional() }),
  z.strictObject({ type: z.literal('companion.personas.activate'), companionId: id, id }),
  z.strictObject({ type: z.literal('companion.personas.delete'), companionId: id, id }),
  z.strictObject({ type: z.literal('companion.personas.restore'), companionId: id, id: id.optional() }),
  z.strictObject({ type: z.literal('companion.appearance'), companionId: id, patch: appearancePatch.optional() }),
] as const;
export const botRequestSchema = z.discriminatedUnion('type', [
  workRequest, workAction,
  z.strictObject({ type: z.literal('work.directory'), conversationId: id, offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }),
  z.strictObject({ type: z.literal('work.options'), conversationId: id }),
  z.strictObject({ type: z.literal('work.turn'), conversationId: id, replyId: id }),
  z.strictObject({ type: z.literal('chat.activity'), conversationId: id }),
  ...botMemoryMaintenanceSchemas,
  ...companionCardSettings,
  z.strictObject({type:z.literal('companion.workspace.pick'),companionId:id.optional(), exact:z.boolean().optional()}),
  z.strictObject({ type: z.literal('companion.appearance.migrate'), companionId:id, legacy:appearancePatch }),
  z.strictObject({ type: z.literal('state'), conversationId: id.optional(), before: z.number().int().positive().optional(), surface: z.enum(['call', 'chat']).optional(), currentTopicOnly: z.boolean().optional(), viewTopicId: id.optional(), callAfter: z.number().int().nonnegative().optional(), callReplyIds: z.array(id).max(80).optional() }),
  z.strictObject({ type: z.literal('presence.resume.get') }),
  z.strictObject({ type: z.literal('call.reserve'), conversationId: id, sessionId: z.uuid() }),
  z.strictObject({ type: z.literal('call.release'), conversationId: id, sessionId: z.uuid() }),
  z.strictObject({ type: z.literal('desktop.reserve'), conversationId: id, sessionId: z.uuid() }),
  z.strictObject({ type: z.literal('desktop.release'), conversationId: id, sessionId: z.uuid(), endPresence: z.literal(true).optional() }),
  z.strictObject({ type: z.literal('call.open'), conversationId: id, sessionId: z.uuid().optional() }),
  z.strictObject({ type: z.literal('desktop.open'), conversationId: id, sessionId: z.uuid(), mode: z.enum(['compact', 'character']) }),
  z.strictObject({ type: z.literal('call.model.import'), companionId: id }),
  z.strictObject({ type: z.literal('call.model.reset'), companionId: id }),
  z.strictObject({ type: z.literal('user.identity'), ...userProfileFields, avatar:profilePicture.nullable().optional() }),
  z.strictObject({type:z.literal('companion.figures.get'), companionId:id}),
  publicFigures.extend({type:z.literal('companion.figures.save'), companionId:id}),
  z.strictObject({ type: z.literal('call.interrupt'), conversationId: id, topicId: id.optional(), requestId: id,
    replies: z.array(z.strictObject({ messageId: id, throughSegmentId: id.optional() })).max(80) }),
  z.strictObject({ type: z.literal('history.search'), conversationId: id, query: z.string().max(200).refine(value => !value.includes('\0')).default(''), filter: z.enum(['all', 'media', 'stickers', 'files', 'links']).optional(), before: z.number().int().positive().optional(), limit: z.number().int().min(1).max(80).optional() }),
  z.strictObject({ type: z.literal('companion.create'), ...companionAccessFields, profile:characterProfileSchema.optional(), name: profileName, persona: profilePrompt, portrait: portraitDraftSchema.optional(), workerConcurrency: botWorkerConcurrencySchema.optional() }),
  z.strictObject({ type: z.literal('companion.update'), ...companionAccessFields, profile:characterProfileSchema.optional(), companionId: id, name: profileName, persona: profilePrompt.optional(), workerConcurrency: botWorkerConcurrencySchema.optional() }),
  z.strictObject({ type: z.literal('companion.data.clear'), companionId: id, requestId: id }),
  z.strictObject({ type: z.literal('companion.delete'), companionId: id, requestId: id }),
  z.strictObject({ type: z.literal('companion.portrait.get'), companionId: id }),
  z.strictObject({ type: z.literal('companion.portrait.save'), companionId: id, source: portraitSourceSchema.optional(), useDefault:z.boolean().optional(), crop: portraitCropSchema, expectedRevision: id.optional() }),
  z.strictObject({ type: z.literal('companion.avatar'), companionId: id, avatar: companionAvatarSchema.nullable(), expectedRevision:id.optional() }),
  z.strictObject({ type: z.literal('companion.data.clear.status'), companionId: id }),
  z.strictObject({ type: z.literal('contacts.create'), name: contactGroupName, companionId: id.optional() }),
  z.strictObject({ type: z.literal('contacts.rename'), id, name: contactGroupName }),
  z.strictObject({ type: z.literal('contacts.delete'), id }),
  z.strictObject({ type: z.literal('contacts.move'), companionId: id, groupId: id.nullable() }),
  z.strictObject({ type: z.literal('companion.relationships.list'), companionId: id, before: z.number().int().safe().positive().optional() }),
  z.strictObject({ type: z.literal('companion.relationships.undo'), companionId: id, path: id, record: z.number().int().safe().positive() }),
  z.strictObject({ type: z.literal('companion.growth.list'), companionId: id, path: id.optional(), filter:growthFilter.optional(), before: z.number().int().positive().optional() }),
  z.strictObject({ type: z.literal('companion.growth.source'), companionId: id, path: id, record: z.number().int().positive(), second: z.boolean().optional() }),
  z.strictObject({ type: z.literal('companion.growth.change'), companionId: id, path: id, record: z.number().int().positive(), action: z.enum(['share','unshare','undo']) }),
  z.strictObject({ type: z.literal('conversation.open'), companionId: id }),
  z.strictObject({ type: z.literal('conversation.peer.open'), memberIds: z.tuple([id, id]) }),
  z.strictObject({ type: z.literal('conversation.peer.join'), conversationId: id, title: z.string().trim().min(1).max(120).optional() }),
  z.strictObject({ type: z.literal('conversation.create'), title: z.string().trim().min(1).max(120), kind: z.enum(['group', 'world']), memberIds: z.array(id).min(1).max(BOT_GROUP_MEMBER_LIMIT), participationMode: z.enum(['automatic', 'all', 'mentions']).optional() })
    .refine(input=>input.kind!=='world' || input.memberIds.length<=16, {message:'世界会话最多可加入 16 位伙伴。'}),
  z.strictObject({ type: z.literal('conversation.members'), conversationId:id, memberIds:z.array(id).min(1).max(BOT_GROUP_MEMBER_LIMIT+1) }),
  z.strictObject({ type: z.literal('conversation.archive'), conversationId:id, archived:z.boolean() }),
  z.strictObject({ type: z.literal('conversation.dissolve'), conversationId:id }),
  z.strictObject({ type: z.literal('conversation.announcement'), conversationId: id, content: z.string().max(4000).refine(value => !value.includes('\0')),
    expectedUpdatedAt: z.string().datetime().nullable().optional() }),
  z.strictObject({ type: z.literal('conversation.policy'), conversationId: id, participationMode: z.enum(['automatic', 'all', 'mentions']) }),
  z.strictObject({ type: z.literal('conversation.pin'), conversationId: id, pinned: z.boolean() }),
  z.strictObject({ type: z.literal('message.send'), conversationId: id, content: z.string().trim().max(64000), requestId: id, quoteMessageId: id.optional(), attachmentIds: z.array(id).max(16).optional(), topicId: id.optional(), newTopic: z.boolean().optional(), delivery: z.enum(['queue','steer','interrupt']).optional(), browserContextId: z.string().uuid().optional(), apps: z.array(botAppIdSchema).max(botAppIdSchema.options.length).optional(), surface: z.literal('call').optional(),
    memoryScope: z.discriminatedUnion('mode', [
      z.strictObject({mode:z.literal('off')}),
      z.strictObject({mode:z.literal('range'),fromDate:z.iso.date(),toDate:z.iso.date()}),
    ]).refine(value => value.mode !== 'range' || value.fromDate <= value.toDate, {message:'请检查日记起止日期。'}).optional() })
    .refine(input => !!input.content || !!input.attachmentIds?.length, { message: '消息需要文字或真实附件。' }),
  z.strictObject({ type: z.literal('reply.cancel'), messageId: id }),
  z.strictObject({ type: z.literal('execution.answer'), messageId: id, questionId: id, text: z.string().trim().min(1).max(12000) }),
  z.strictObject({ type: z.literal('execution.workbench'), messageId: id }),
  z.strictObject({ type: z.literal('execution.approval'), messageId: id, approvalId: id, approved: z.boolean() }),
  z.strictObject({ type: z.literal('execution.continue'), messageId: id, requestId: id, text: z.string().trim().max(64000).optional() }),
  z.strictObject({ type: z.literal('topic.list'), conversationId: id, query: z.string().max(200).optional(), before: z.string().max(300).optional(),mode:z.enum(['recent','all','favorites']).optional() }),
  z.strictObject({type:z.literal('topic.flags'),conversationId:id,topicId:id,pinned:z.boolean().optional(),favorite:z.boolean().optional()}),
  z.strictObject({type:z.literal('topic.rename'),conversationId:id,topicId:id,title:z.string().trim().min(1).max(100).refine(value=>!value.includes('\0')),requestId:id}),
  z.strictObject({ type: z.literal('topic.new'), conversationId: id, requestId: id }),
  z.strictObject({ type: z.literal('topic.select'), conversationId: id, topicId: id }),
  z.strictObject({type:z.literal('topic.context'),conversationId:id,topicId:id,companionId:id}),
  z.strictObject({ type: z.literal('topic.compact'), conversationId: id, topicId: id, companionId: id, requestId: id }),
  z.strictObject({ type: z.literal('message.guide'), conversationId: id, messageId: id }),
  z.strictObject({ type: z.literal('message.dequeue'), conversationId: id, messageId: id }),




  z.strictObject({ type: z.literal('memory.search'), conversationId: id, companionId: id, query: z.string().trim().min(1).max(4000) }),
  z.strictObject({ type: z.literal('memory.knowledge.put'), conversationId: id, companionId: id,
    library: z.string().trim().min(1).max(100), fileName: z.string().trim().max(240).regex(/^[^/\\]+\.(?:md|txt|html|json)$/iu),
    content: z.string().min(1).max(2 * 1024 * 1024) }),
  z.strictObject({ type: z.literal('memory.remember'), conversationId: id, companionId: id, content: z.string().trim().min(1).max(24000), requestId: id.optional(), tags: z.array(z.string().trim().min(1).max(64)).max(12).optional() }),
  z.strictObject({ type: z.literal('memory.inspect'), conversationId: id, companionId: id }),
  z.strictObject({ type: z.literal('memory.list'), conversationId: id, companionId: id }),
  z.strictObject({ type: z.literal('presence.learning.days'), conversationId: id, companionId: id, experiences: z.boolean().optional(),
    fromDay: z.iso.date().optional(), toDay: z.iso.date().optional(), recent: z.boolean().optional() }),
  z.strictObject({ type: z.literal('presence.learning.observations'), conversationId: id, companionId: id, day: z.iso.date(),
    filter: z.enum(['visual','clip','audio','message','journal']).optional(),
    experiences: z.boolean().optional(), conversationKind: z.enum(['direct','peer','group','schedule']).optional(),
    after: experiencePosition.optional(),
    from: z.number().int().optional(), to: z.number().int().optional(), order: z.enum(['asc','desc']).optional(),
    batchId: z.uuid().optional(), offset: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(50).optional(),
    groupOffset: z.number().int().nonnegative().optional(), show: z.boolean().optional() }),
  z.strictObject({ type: z.literal('presence.learning.media'), conversationId: id, companionId: id, day: z.iso.date(), id: z.uuid() }),
  z.strictObject({ type: z.literal('presence.learning.edit'), conversationId: id, companionId: id, day: z.iso.date(), edit: observationEdit }),
  z.strictObject({ type: z.literal('presence.learning.review'), conversationId: id, companionId: id, day: z.iso.date(), batchId: z.uuid() }),
  z.strictObject({ type: z.literal('presence.learning.diaries'), conversationId: id, companionId: id, day: z.iso.date(), cursor: z.string().max(1000).optional() }),
  z.strictObject({ type: z.literal('presence.learning.transcripts'), conversationId: id, companionId: id,
    day: z.iso.date(), offset: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(50).optional() }),
  z.strictObject({ type: z.literal('memory.catalog'), conversationId: id, companionId: id, query: z.string().max(4000).optional(), tag: z.string().max(64).optional(), cursor: z.string().max(1000).optional(), limit: z.number().int().min(1).max(60).optional(), allConversations: z.boolean().optional(), sourceConversationId: id.optional() }),
  z.strictObject({ type: z.literal('memory.note'), conversationId: id, companionId: id, id, sourceConversationId: id.optional() }),
  z.strictObject({ type: z.literal('memory.update'), conversationId: id, companionId: id, id, expectedChecksum: z.string().regex(/^[a-f0-9]{32}$/), content: z.string().trim().min(1).max(24000), tags: z.array(z.string().trim().min(1).max(64)).max(12).optional() }),
  z.strictObject({ type: z.literal('memory.organize'), conversationId: id, companionId: id,
    sources: z.array(z.strictObject({ id, expectedChecksum: z.string().regex(/^[a-f0-9]{32}$/) })).min(2).max(20),
    content: z.string().trim().min(1).max(24000), tags: z.array(z.string().trim().min(1).max(64)).max(12).optional() }),
  z.strictObject({ type: z.literal('memory.riverFix'), conversationId: id, companionId: id, input: riverFixInput }),
  z.strictObject({ type: z.literal('memory.graph'), conversationId: id, companionId: id, messageId: id,
    traceQuery: z.string().trim().min(1).max(1000).optional() }),
  z.strictObject({ type: z.literal('memory.dshContext'), conversationId: id, companionId: id, messageId: id }),
  z.strictObject({ type: z.literal('memory.recall'), conversationId: id, companionId: id, query: z.string().trim().min(1).max(4000), mode: z.enum(['passive', 'semantic', 'history', 'thread']) }),
  z.strictObject({ type: z.literal('memory.recall.records'), conversationId: id, companionId: id, limit: z.number().int().min(1).max(20).optional() }),
  z.strictObject({ type: z.literal('memory.forget'), conversationId: id, companionId: id, id, expectedChecksum: z.string().regex(/^[a-f0-9]{32}$/).optional() }),
  z.strictObject({ type: z.literal('world.event'), conversationId: id, content: z.string().trim().min(1).max(16000), requestId: id }),
  z.strictObject({ type: z.literal('world.observe'), conversationId: id, companionId: id }),
  z.strictObject({ type: z.literal('world.act'), conversationId: id, companionId: id, command: botWorldCommandSchema, effectId: id }),
  z.strictObject({ type: z.literal('app.detach'), conversationId: id, topicId: id.optional(), appId: botAppIdSchema }),
  z.strictObject({ type: z.literal('app.frame'), conversationId: id, messageId: id, stepId: z.string().uuid(), large: z.boolean() }),
  z.strictObject({ type: z.literal('computer'), conversationId: id, companionId: id, command: computerCommand }),
  z.strictObject({ type:z.literal('computer.preview'), conversationId:id, companionId:id, tabId:id }),
  z.strictObject({ type:z.literal('computer.screen'), conversationId:id, companionId:id }),
  z.strictObject({ type: z.literal('app.browser.clear'), conversationId: id, topicId: id.optional() }),
  z.strictObject({ type: z.literal('app.browser'), conversationId: id, topicId: id.optional(), referenceId: z.string().uuid() }),
  z.strictObject({ type:z.literal('box.appearance.result'),requestId:id,settings:boxAppearanceResult,error:z.string().max(500).optional() }),
  z.strictObject({ type: z.literal('app.connect'), conversationId: id, appId: botAppIdSchema, topicId: id.optional() }),
]);
export type BotRequest = z.infer<typeof botRequestSchema>;
export interface BotResponse { appFrame?: string; computer?: PersonalComputer }
export interface BotResponse { workDirectory?: TopicWork[]; work?: TopicWork; workOptions?: WorkOptions; userAvatar?:string; figures?:PublicFigures }
export interface BotResponse { workTurn?: Pick<BotMessage,'id'|'conversationId'|'sequence'|'topic'|'execution'> }
export interface BotPresenceLearningDay { day: string; pending: number; organized: number; indexing: number; skipped: number; reviewedWithoutDiary?: number; learnedAt?: number; dayOrganized: boolean; messages?: number; scheduleEvents?: number; journals?: number }
export type BotPresenceTranscriptStatus = 'ready' | 'silent' | 'no-audio' | 'unavailable' | 'failed' | 'expired' | 'pending';
export interface BotPresenceTranscriptRow {
  id: string; recordingId: string; recordedAt: number; from: number; to: number;
  startSeconds: number | null; endSeconds: number | null; text: string | null; status: BotPresenceTranscriptStatus;
  corrected?: boolean; excluded?: boolean;
}
export interface BotPresenceTranscriptPage { items: BotPresenceTranscriptRow[]; nextOffset?: number }
export interface BotPresenceObservationBatch {
  id: string; from: number; to: number;
  stage: 'collecting' | 'preprocessing' | 'queued' | 'waiting-for-idle' | 'retrying' | 'organizing' | 'indexing' | 'learned' | 'reviewed' | 'discarded' | 'invalid';
  eligibleAt?: number; editable?: boolean; canReview?: boolean;
}
export interface BotPresenceObservation {
  /** Published chat outside a learning batch has an empty batchId and is read-only here. */
  id: string; batchId: string; from: number; to: number; kind: 'screen' | 'motion' | 'clip' | 'message' | 'audio' | 'journal';
  fileState?: 'writing' | 'available' | 'cleared' | 'unavailable'; availableUntil?: number; bytes?: number; observations?: number;
  processing?: BotPresenceTranscriptStatus | 'writing' | 'transcribing' | 'retrying';
  recordingId?: string; recordedAt?: number; startSeconds?: number | null; endSeconds?: number | null;
  text?: string | null; sender?: string;
  conversationId?: string; conversationTitle?: string; conversationKind?: 'direct' | 'peer' | 'group' | 'schedule'; senderId?: string; attachmentCount?: number;
  scheduleStatus?: 'done' | 'failed' | 'cancelled';
  journalKind?: 'batch' | 'day' | 'conversation' | 'active'; sourceEventId?: string; noteId?: string;
  annotation?: string; originalText?: string; corrected?: boolean; excluded?: boolean; inheritedExclusion?: boolean; editRevision?: number;
}
export interface BotPresencePreprocessingGroup {
  id: string; batchId: string; from: number; to: number; screens: number; clips: number; messages: number;
  utterances: number; representativeIds: string[]; duplicates: number;
  excerpts?: { id: string; at: number; kind: 'message' | 'audio'; text: string }[];
}
export interface BotJournalProgress {
  pending:number; batches:number; retries:number; paused:number; skipped:number; indexed:number; failed:number;
  status:'idle'|'waiting'|'running'|'writing'|'retrying'|'paused'|'skipped'|'indexed'|'failed';
  nextAt?:number; lastAt?:number; nextDay?:string;
  waitingFor?:'silence'|'spacing'|'midnight'|'backlog';
  reason?:'quiet'|'busy'|'disabled'|'model'|'memory'|'invalid'|'interrupted'|'error'|'legacy';
}
export interface BotMaintenanceOpportunity {
  state:'disabled'|'empty'|'scheduled'|'queued'|'running'|'retry'|'blocked';
  at?:string;
  settlingDays?:number;
  lastSuccessAt?:string;
}
export interface BotDailyReviewProgress {
  day:string;
  state:'waiting'|'running'|'retry'|'paused';
  at:number;
}
export interface BotExperiencePlan {
  review?:BotDailyReviewProgress;
  journal:BotJournalProgress;
  desktop:{pending:number; invalid:number; nextAt?:number; running:boolean; indexing:boolean;review?:BotDailyReviewProgress};
  dream:BotMaintenanceOpportunity;
  organize:BotMaintenanceOpportunity;
}
export interface BotPresenceObservationPage {
  plan?:BotExperiencePlan;
  batches: BotPresenceObservationBatch[]; items: BotPresenceObservation[]; nextOffset?: number;
  nextPosition?: z.infer<typeof experiencePosition>;
  groups?: BotPresencePreprocessingGroup[]; nextGroupOffset?: number;
  totals?: { screens: number; motion: number; clips: number; utterances: number; messages: number; processingClips: number;
    directMessages?: number; peerMessages?: number; groupMessages?: number; scheduleEvents?: number; journals?: number };
}
export type BotPresenceObservationFilter = NonNullable<Extract<BotRequest, { type: 'presence.learning.observations' }>['filter']>;
export interface BotPresenceObservationMedia { mimeType: 'image/jpeg' | 'video/webm'; bytes: Uint8Array }
export interface BotResponse { approvalMode?:ApprovalMode; workspace?:{path:string;parent?:string;exact?:boolean}; portrait?: PortraitDraft & { revision:string }; appearance?: CompanionAppearance; growth?: GrowthPage; growthSource?: {kind:'message'|'work'|'diary'; text:string}; presenceObservations?: BotPresenceObservationPage; presenceMedia?: BotPresenceObservationMedia }
export interface BotResponse { presenceResume?: BotPresenceResume; presenceDays?: BotPresenceLearningDay[]; presenceTranscripts?: BotPresenceTranscriptPage }
export interface BotResponse { relationships?: BotRelationships; dshContext?: BotDshContextTimeline }
export interface BotResponse { userName?: string; schedule?: CompanionScheduleState; callModel?: BotCallModel; callStage?: BotCallStage; interruptedReplyIds?: string[]; app?: BotAppConnection; topicContext?:BotTopicContext; ok: boolean; error?: string; snapshot?: BotSnapshot; conversationId?: string; messageId?: string; replyMessageIds?: string[]; memory?: unknown; world?: BotWorldSnapshot; history?: BotHistoryPage; taskPage?: BotTaskPage; task?: BotTask; taskRemoved?: boolean; personas?: BotPersonaTemplateList; persona?: BotPersonaTemplate; cleanup?: BotDataCleanup; topics?: BotNativeTopic[]; nextTopicCursor?: string; topicListStale?: boolean; topicListError?: string; topic?: BotNativeTopic; compacted?: boolean; compactionSettled?: boolean }
export type BotEvent = { type: 'changed'; conversationId?: string }
  | { type: 'memory-invalidated'; conversationId: string; companionId: string }
  | {type:'box-appearance';requestId:string;patch:BoxAppearance;imageDataUrl?:string}
  | {type:'stickers-changed'; companionId:string; conversationId:string}
  | {type:'workspace-changed'|'approval-changed'|'call-model-changed';companionId:string}
  | {type:'appearance-changed'; companionId:string}
  | {type:'growth-changed'; companionId:string}
  | { type: 'computer-reset'; conversationId:string; companionId:string; app?:BotAppId }
  | { type: 'music-present'; conversationId: string; surface: 'chat' | 'call'; cardId: string }
  | { type: 'video-present'; conversationId: string; surface: 'chat' | 'call'; cardId: string }
  | { type: 'progress'; conversationId: string; messageId: string; progress: BotReplyProgress }
  | { type: 'data-cleared'; companionId: string; deleted?: boolean }
  | { type: 'text'; conversationId: string; messageId: string; text: string }
  | { type: 'error'; conversationId?: string; message: string };
export const BOT_INBOX_CHANNEL = 'companion-bot:message-inbox';
export interface BotInboxEvent { counts: Record<string, number>; openRoom?: string }
export interface WorldlineBoxBotApi {
  onPushToTalk?(listener: (event: BotPushToTalkEvent) => void): () => void;
  inbox?(readRoom?: string, through?: number): Promise<Record<string, number>>;
  onInbox?(listener: (event: BotInboxEvent) => void): () => void;
  request(input: BotRequest): Promise<BotResponse>;
  onEvent(listener: (event: BotEvent) => void): () => void;
  speech?(input: BotSpeechRequest): Promise<{ ok: boolean; error?: string }>;
  onSpeech?(listener: (event: BotSpeechEvent) => void): () => void;
}
export const botSpeechRequest = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('play'), id: z.string().uuid(), conversationId: id, messageId: id, partId: id.optional(), pageIndex: z.number().int().nonnegative().optional() }),
  z.strictObject({ type: z.literal('stop'), id: z.string().uuid() }),
]);
export type BotSpeechRequest = z.infer<typeof botSpeechRequest>;
export type BotSpeechEvent = { id: string; audio?: Uint8Array; done?: boolean; error?: string };
export interface BotResponse { userBio?: string; legacyCallConversationId?: string; guiding?: boolean }
