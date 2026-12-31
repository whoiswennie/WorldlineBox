import { createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import type { AiApiFormat } from '../../shared/ai-endpoints';
import type { NativeHostClient, NativeHostEvent } from '../dsh/native-host-client';
import { DshHostUnavailableError, isDshHostUnavailableError } from '../dsh/host-errors';
import type {BotNativeReplyOutput} from '../../shared/companion-bot';
import {botNativeContextSchema,type BotDshContextTimeline,type BotNativeContext} from '../../shared/companion-native-context';
import { botNativeTopicStatesSchema, type BotNativeTopicState } from '../../shared/companion-native-topics';

export interface BotDshModel {
  apiFormat: AiApiFormat; model: string; baseUrl: string; apiKey: string;
  contextWindow?: number; maxTokens?: number; maxOutputTokens?: number;
  /** Verified/explicit capability. Unknown compatible routes may attempt native
   * images and surface the actual provider rejection without inventing support. */
  imageSupport?: 'supported' | 'unsupported' | 'unknown';
  inputModalities?: readonly ('text' | 'image')[];
  /** Capacity origin retained when resolved limits are passed into the App loop. */
  contextWindowSource?: 'explicit' | 'metadata' | 'official-default' | 'unknown';
}
export interface BotDshTool { name: string; description: string; parameters: object }
export interface BotDshCallback { url: string; token: string }
export interface BotDshAudience { conversationId: string; kind: 'direct' | 'group' | 'peer' | 'world'; allowedConversationIds: string[]; purpose?: 'memory-work' }
export type NativeGatewayResponse = (requestId: string, response: boolean | string) => Promise<boolean>;
export interface BotDshRun {
  audience?: BotDshAudience;
  checkRetiredSessions?: boolean;
  laneId: string; eventId: string; cwd: string; system: string; prompt: string;
  /** Only populated for the first native turn of a topic. The turn payload
   * persists it inside DSH's own message history, so later turns omit it. */
  topicContext?: string;
  memoryContext?: string;
  memoryRestricted?: boolean;
  observationImages?: { data: string; name: string }[];
  /** Send the complete automated observation (including text and images)
   * only to this turn. Ordinary user messages and attachments are durable. */
  ephemeralObservation?: boolean;
  /** Preserve the user's question for follow-ups while expiring the camera pixels. */
  cameraQuestion?: string;
  model: BotDshModel; tools: readonly BotDshTool[]; callback: BotDshCallback;
  role?: 'brain' | 'worker'; instanceId?: string; signal?: AbortSignal;
  /** A user explicitly resumed this task after stopping its execution Host. */
  resumeHost?: boolean;
  /** Chat cannot start a stopped host. Record the send boundary before issuing the native turn. */
  runningOnly?: boolean;
  beforeSendTurn?(): void;
  /** Reconcile this exact event before trying to reattach its native session. */
  reconcile?: boolean;
  onAdmitted?(): void;
  /** Trusted launcher display metadata. Each worker retains its own cwd. */
  workspaceTitle?: string;
  workspaceParent?: { path: string; title: string };
  sessionTitle?: string;
  /** Continue this exact durable output checkpoint within the same native session. */
  continueAfterSeq?: number;
  userContinuation?: string;
  /** Action-free structured jobs resume the unfinished document verbatim. */
  continuationPrompt?: string;
  workerAccess?: 'scoped' | 'full';
  /** Extra controlled host tools augment the native worker catalog. */
  workerTools?: readonly BotDshTool[];
  /** For automatic observations. Hide inherited/session tools and show only matching host tools for this turn. */
  visibleWorkerTools?: readonly string[];
  gatewayInteractions?: boolean;
  onEvent?(event: NativeHostEvent, decide?: (requestId: string, approved: boolean) => Promise<boolean>, respond?: NativeGatewayResponse): void;
}
export interface BotDshResult { artifacts?: Array<{ path: string; description?: string }>;outputs?:BotNativeReplyOutput[]; text: string; sessionId: string; eventId: string; status: 'succeeded' | 'cancelled' | 'failed'; error?: string; inputContextCommitted?: boolean; outputCheckpoint?: number; quarantined?: true; peerResultsReceipt?: string }
export interface BotDshCancelAck { accepted: boolean; result?: BotDshResult; absent?: boolean; paused?: boolean; sessionId?: string; eventId?: string; requiresAttachment?: boolean }
export class BotDshPauseAcknowledgedError extends Error {
  readonly code = 'BOT_PAUSE_ACKNOWLEDGED';
  constructor() { super('Native worker pause is durably confirmed; its original event and Session are retained.'); }
}
export class BotDshAbortAcknowledgedError extends Error {
  readonly code = 'BOT_ABORT_ACKNOWLEDGED';
  constructor(readonly result: BotDshResult) { super('Native event cancellation reconciled with a durable terminal receipt.'); }
}
export interface BotDshHost { client: NativeHostClient; instance?: { id: string }; runtime?: { id: string; version: string } }
export interface BotDshBrainOptions {
  getHost(instanceId?: string, signal?: AbortSignal, nativeLaneId?: string, options?: { explicit?: boolean; runningOnly?: boolean }): Promise<BotDshHost>;
  acquireLease?(host: BotDshHost): () => void;
}
export interface BotDshHandoff {
  format: 'worldlinebox-bot-handoff-v1'; laneId: string; sessionId: string; throughEventId: string; nativeCursor: number;
  summaryText: string; summarySeq: number; compactionId: string; coveredEventSeqs: number[];
  tail: Array<{ id: string; role: string; content: unknown[]; source: Record<string, unknown> }>;
}
export class BotDshDeliveryUnknownError extends Error {
  readonly code = 'BOT_DELIVERY_UNKNOWN';
  constructor(error: unknown, readonly stage: 'host' | 'attach' | 'turn' | 'stream' | 'cancel' | 'unknown' = 'unknown') {
    super(`Native event delivery or stream outcome is unknown (${stage}): ` + (error instanceof Error ? error.message : String(error)), { cause: error });
  }
}
export class BotDshTurnFailedError extends Error {
  readonly code = 'BOT_TERMINAL_FAILED';
  constructor(readonly eventId: string, message: string, readonly partialText?: string, readonly inputContextCommitted?: boolean, readonly quarantined?: true, readonly result?: BotDshResult) { super(message); }
}
export class BotDshOutputLimitError extends Error {
  readonly code = 'BOT_OUTPUT_LIMIT';
  constructor(readonly eventId: string, readonly sessionId: string, readonly checkpoint: number, readonly partialText: string, readonly inputContextCommitted?: boolean, readonly result?: BotDshResult) {
    super('执行器连续输出尚未完成，进展已保存；可以在原任务上继续。');
  }
}
export class BotDshLaneBusyError extends Error {
  readonly code = 'BOT_LANE_BUSY';
  constructor(message = 'This companion lane already has an active turn or maintenance operation.') { super(message); }
}
export class BotDshEffectUnknownError extends Error {
  readonly code = 'BOT_EFFECT_UNKNOWN';
  constructor(readonly callId?: string, message = 'A worker effect requires explicit reconciliation before continuing.') { super(message); }
}

type CancelInput = Omit<BotDshRun, 'prompt' | 'onEvent' | 'signal' | 'resumeHost'>;
interface PendingStop { promise: Promise<BotDshCancelAck>; input: CancelInput; suspend: boolean }
const isTerminalStatus = (value: unknown): value is BotDshResult['status'] =>
  value === 'succeeded' || value === 'cancelled' || value === 'failed';
const isTurnReceipt = (result: BotDshResult, sessionId: string, eventId: string) =>
  result.sessionId === sessionId && result.eventId === eventId && isTerminalStatus(result.status) && typeof result.text === 'string';
const cancellationInput = (input: Omit<BotDshRun, 'prompt' | 'onEvent'>): CancelInput => ({
  laneId: input.laneId, eventId: input.eventId, cwd: input.cwd, system: input.system, model: input.model, audience: input.audience, checkRetiredSessions: input.checkRetiredSessions,
  tools: input.tools, callback: input.callback, role: input.role, instanceId: input.instanceId,
  workerAccess: input.workerAccess, workerTools: input.workerTools, visibleWorkerTools: input.visibleWorkerTools, workspaceTitle: input.workspaceTitle, runningOnly: input.runningOnly,
  workspaceParent: input.workspaceParent, sessionTitle: input.sessionTitle,
});

export function withTopicBootstrap(prompt: string, topicContext: string): string {
  const history = topicContext.trim();
  if (!history) return prompt;
  try {
    const envelope = JSON.parse(prompt) as unknown;
    if (envelope && typeof envelope === 'object' && !Array.isArray(envelope))
      return JSON.stringify({ ...(envelope as Record<string, unknown>), topicBootstrap: history });
  } catch { /* Keep the original prompt shape for legacy callers. */ }
  return `${prompt}\n\n【当前话题启动背景（只读历史）】\n${history}\n【当前话题启动背景结束】`;
}

/** DSH owns inference, tool dispatch, native history and compaction. This
 * adapter only submits durable, idempotent lane events and observes output. */
export class BotDshBrain {
  private readonly active = new Map<string, { client: NativeHostClient; eventId: string; finished: Promise<void>; acquireUse(): () => void; stopStream(reason: Error): void }>();
  private readonly pendingStops = new Map<string, PendingStop>();
  private readonly openingLanes = new Set<string>();
  constructor(private readonly options: BotDshBrainOptions) {}
  private async getHost(instanceId: string | undefined, signal: AbortSignal | undefined, laneId: string, options?: { explicit?: boolean; runningOnly?: boolean }): Promise<BotDshHost> {
    try { return await this.options.getHost(instanceId, signal, laneId, options); }
    catch (error) {
      if (signal?.aborted || isDshHostUnavailableError(error) || error && typeof error === 'object' && 'code' in error && error.code === 'BOT_HOST_MIGRATION_BLOCKED') throw error;
      throw new DshHostUnavailableError('startup', 'DSH 执行器暂时无法连接，请检查实例后继续原任务。', instanceId, error);
    }
  }
  private stopReceipt(ack: BotDshCancelAck, sessionId: string, eventId: string, suspend: boolean): BotDshCancelAck {
    if (ack.result) {
      if (!isTurnReceipt(ack.result, sessionId, eventId))
        throw new BotDshDeliveryUnknownError('Native cancellation receipt identity or terminal status changed.', 'cancel');
      return ack;
    }
    if (ack.absent === true) {
      // Older /lanes/:id/cancel responses omit duplicate identity fields. The
      // authenticated route and request still bind this absence to the event.
      if (ack.sessionId !== undefined && ack.sessionId !== sessionId || ack.eventId !== undefined && ack.eventId !== eventId)
        throw new BotDshDeliveryUnknownError('Native absence receipt identity changed.', 'cancel');
      return ack;
    }
    if (suspend && ack.accepted === true && ack.paused === true && ack.sessionId === sessionId && ack.eventId === eventId) return ack;
    throw new BotDshDeliveryUnknownError('Native control did not prove a terminal, absent or durably paused event.', 'cancel');
  }
  private async withHost<T>(instanceId: string | undefined, signal: AbortSignal | undefined, laneId: string,
    work: (host: BotDshHost) => Promise<T>): Promise<T> {
    const host = await this.getHost(instanceId, signal, laneId), release = this.options.acquireLease?.(host);
    try { return await work(host); } finally { release?.(); }
  }
  static sessionId(laneId: string): string { return 'wlb-bot-' + createHash('sha256').update(laneId).digest('hex'); }
  static companionWorkspace(root: string, companionId: string): string {
    return path.join(root, 'workspaces', createHash('sha256').update(companionId).digest('hex'));
  }
  static diaryDirectory(root: string, companionId: string): string {
    return path.join(root, 'presence-learning', createHash('sha256').update(companionId).digest('hex'));
  }
  /** Acknowledgement after the journal has staged the result or retired the
   * attempt. Safe to repeat after a crash, without starting a stopped Host. */
  static async forgetDiaryReceipt(root: string, companionId: string, eventId: string): Promise<void> {
    if (!eventId.startsWith('presence-diary-')) throw Error('Invalid private diary receipt.');
    const directory = path.join(this.diaryDirectory(root, companionId), '.worldlinebox-brain');
    await rm(path.join(directory, createHash('sha256').update(eventId).digest('hex') + '.json'), { force: true });
    await rm(path.join(directory, this.sessionId(eventId) + '-pending.json'), { force: true });
  }

  async revokeApplications(laneId: string, names: string[], system: string, tools?: BotDshTool[]): Promise<void> {
    const signal = AbortSignal.timeout(5000);
    await this.withHost(undefined, signal, laneId, host => host.client.request('/bot/app-revoke', { sessionId: BotDshBrain.sessionId(laneId), laneId, names, system, tools }, signal).then(() => undefined));
  }

  async run(input: BotDshRun): Promise<BotDshResult> {
    input.signal?.throwIfAborted();
    if (input.model.apiFormat !== 'openai_chat') throw new Error('伙伴主脑目前需要 OpenAI Chat Completions 协议，请在模型设置中选择兼容端点。');
    const sessionId = BotDshBrain.sessionId(input.laneId);
    const stopping = this.pendingStops.get(sessionId);
    if (stopping) {
      try { await stopping.promise; }
      catch {
        input.signal?.throwIfAborted();
        // Only a new explicit user resume may reopen a manually stopped Host.
        // Inspect the previous event before any current-event admission. A
        // rejected promise alone must neither poison this lane forever nor
        // become permission to forget uncertain native work and resend it.
        if (input.resumeHost) await this.getHost(stopping.input.instanceId, input.signal, stopping.input.laneId, { explicit: true, runningOnly: input.runningOnly });
        await this.cancelDurable({ ...stopping.input, signal: input.signal }, stopping.suspend);
      }
      await this.active.get(sessionId)?.finished;
    }
    input.signal?.throwIfAborted();
    if (this.active.has(sessionId) || this.openingLanes.has(sessionId)) throw new BotDshLaneBusyError();
    this.openingLanes.add(sessionId);
    let client: NativeHostClient, release: (() => void) | undefined,
      created: { sessionId: string; cursor: number; result?: BotDshResult }, attachmentStage: 'host' | 'attach' = 'host';
    let acquireUse!: () => () => void;
    try {
      const host = await this.getHost(input.instanceId, input.signal, input.laneId, { explicit: input.resumeHost === true, runningOnly: input.runningOnly });
      input.signal?.throwIfAborted();
      release = this.options.acquireLease?.(host); client = host.client;
      acquireUse = () => this.options.acquireLease?.(host) ?? (() => undefined);
      attachmentStage = 'attach';
      created = await client.request('/bot/lanes', {
        ...(input.reconcile && input.continueAfterSeq === undefined && { reconcile: true }),
        ...(input.gatewayInteractions && { gatewayEventId: input.eventId }),
        sessionId, laneId: input.laneId, eventId: input.eventId, cwd: input.cwd, system: input.system, audience: input.audience, memoryContext: input.memoryContext, checkRetiredSessions: input.checkRetiredSessions,
        ...(input.memoryRestricted && { memoryRestricted: true }),
        model: input.model, tools: input.tools, callback: input.callback, role: input.role ?? 'brain', workerAccess: input.workerAccess ?? 'scoped',
        workerTools: input.workerTools, visibleWorkerTools: input.visibleWorkerTools,
        workspaceTitle: input.workspaceTitle, workspaceParent: input.workspaceParent, sessionTitle: input.sessionTitle,
      }, input.signal);
    } catch (error) {
      release?.();
      if (isDshHostUnavailableError(error) || error && typeof error === 'object' && 'code' in error && error.code === 'BOT_HOST_MIGRATION_BLOCKED') throw error;
      if (input.signal?.aborted) throw error;
      if (attachmentStage === 'host') throw new DshHostUnavailableError('startup', 'DSH 执行器暂时无法连接，请检查实例后继续原任务。', input.instanceId, error);
      if (/active turn|active maintenance admission|capacity is occupied|lane is busy/.test(error instanceof Error ? error.message : '')) throw new BotDshLaneBusyError(error instanceof Error ? error.message : undefined);
      // Attaching may resume a previously admitted native inbox. Losing this
      // response does not prove that the original event failed or stayed idle.
      throw new BotDshDeliveryUnknownError(error, attachmentStage);
    } finally { this.openingLanes.delete(sessionId); }
    // The host returns nextSequence - 1, hence -1 for a fresh session.
    if (created?.sessionId !== sessionId || !Number.isSafeInteger(created.cursor) || created.cursor < -1) {
      release?.();
      throw new BotDshDeliveryUnknownError('Native DSH lane identity or event cursor changed.', 'attach');
    }
    let finished!: () => void;
    const streamAbort = new AbortController();
    this.active.set(sessionId, { client, eventId: input.eventId, acquireUse, finished: new Promise<void>(resolve => { finished = resolve; }), stopStream: reason => streamAbort.abort(reason) });
    let stopRequested: Promise<BotDshCancelAck> | undefined;
    const abort = () => {
      const reason = input.signal?.reason;
      const suspend = !!reason && typeof reason === 'object' && 'code' in reason && reason.code === 'BOT_SUSPEND';
      const stopping = client.request<BotDshCancelAck>(`/bot/lanes/${sessionId}/cancel`, { eventId: input.eventId, suspend })
        .then(ack => this.stopReceipt(ack, sessionId, input.eventId, suspend));
      stopRequested = stopping;
      const pending: PendingStop = { promise: stopping, input: cancellationInput(input), suspend };
      this.pendingStops.set(sessionId, pending);
      void stopping.then(() => { if (this.pendingStops.get(sessionId) === pending) this.pendingStops.delete(sessionId); }, () => undefined);
      streamAbort.abort(reason);
    };
    input.signal?.addEventListener('abort', abort, { once: true });
    let terminal = false, deliveryStage: 'turn' | 'stream' = 'turn';
    try {
      input.signal?.throwIfAborted();
      if (!created.result) input.beforeSendTurn?.();
      const turnPrompt = input.topicContext ? withTopicBootstrap(input.prompt, input.topicContext) : input.prompt;
      const admitted = created.result ? { accepted: true, result: created.result }
        : await client.request<{ accepted: boolean; result?: BotDshResult }>(`/bot/lanes/${sessionId}/turn`, {
        eventId: input.eventId, prompt: turnPrompt, userContinuation: input.userContinuation, continueAfterSeq: input.continueAfterSeq, continuationPrompt: input.continuationPrompt,
        observationImages: input.observationImages, ephemeralObservation: input.ephemeralObservation, cameraQuestion: input.cameraQuestion,
      }, input.signal);
      if (admitted.result) {
        // Cold replay bypasses the event stream. Check the stored identity
        // before publishing output, including output that raced a stop.
        if (!isTurnReceipt(admitted.result, sessionId, input.eventId))
          throw new BotDshDeliveryUnknownError('Native replay receipt does not match this turn.', 'turn');
        terminal = true;
        if (input.signal?.aborted) throw new BotDshAbortAcknowledgedError(admitted.result);
        if (admitted.result.status === 'failed') {
          if (Number.isSafeInteger(admitted.result.outputCheckpoint) && admitted.result.outputCheckpoint! >= 0) throw new BotDshOutputLimitError(input.eventId, sessionId, admitted.result.outputCheckpoint!, admitted.result.text, admitted.result.inputContextCommitted, admitted.result);
          throw new BotDshTurnFailedError(input.eventId, admitted.result.error || 'Native companion turn previously failed.', admitted.result.text, admitted.result.inputContextCommitted, undefined, admitted.result);
        }
        return admitted.result;
      }
      if (!admitted.accepted) throw new Error('Native DSH did not accept the companion event.');
      deliveryStage = 'stream';
      input.onAdmitted?.();
      let lastError = '';
      for await (const event of client.events(sessionId, created.cursor, streamAbort.signal, input.eventId)) {
        // Each record is tied to one admitted event; delayed output from the
        // previous turn must never settle a new reply.
        const binding = event as NativeHostEvent & { eventId?: string };
        if (binding.eventId !== input.eventId) continue;
        // Native child sessions travel in nativeSessionId. The enclosing
        // stream must stay bound to this lane across child wakes and restarts.
        if (event.sessionId !== undefined && event.sessionId !== sessionId)
          throw new BotDshDeliveryUnknownError('Native stream belongs to another session.', 'stream');
        if (event.type === 'complete' && !isTerminalStatus(event.status))
          throw new BotDshDeliveryUnknownError('Native stream did not confirm a terminal status.', 'stream');
        if (event.type === 'error') lastError = event.error || event.text || 'Native companion request failed.';
        const decide = event.type === 'approval_required' && event.scope
          ? async (requestId: string, approved: boolean) => {
            const result = await client.request<{ accepted: boolean }>('/bot/approval',
              {sessionId, eventId:input.eventId, requestId, approved}, streamAbort.signal, 10000);
            return result.accepted === true;
          } : undefined;
        const respond = input.gatewayInteractions && event.type === 'approval_required' && event.gatewayReview
          ? async (requestId: string, gatewayResponse: boolean | string) => {
            const result = await client.request<{ accepted: boolean }>('/bot/approval',
              {sessionId, eventId:input.eventId, requestId, gatewayResponse}, streamAbort.signal, 10000);
            return result.accepted === true;
          } : undefined;
        input.onEvent?.(event, decide, respond);
        if (event.type === 'delivery_unknown') throw new BotDshDeliveryUnknownError(event.error || event.summary);
        if (event.type === 'effect_unknown') throw new BotDshEffectUnknownError(event.callId, event.summary);
        if (event.type === 'complete') {
          terminal = true;
          const status = event.status!;
          const committed = (event as NativeHostEvent & { inputContextCommitted?: boolean }).inputContextCommitted;
          const result = { text: event.text ?? '', sessionId, eventId: input.eventId, status, artifacts: event.artifacts,outputs:event.outputs,
            ...(typeof committed === 'boolean' ? { inputContextCommitted: committed } : {}),
            ...(event.peerResultsReceipt ? { peerResultsReceipt: event.peerResultsReceipt } : {}) };
          if (input.signal?.aborted) throw new BotDshAbortAcknowledgedError(result);
          if (status === 'failed') {
            const checkpoint = (event as NativeHostEvent & { outputCheckpoint?: number }).outputCheckpoint;
            if (Number.isSafeInteger(checkpoint) && checkpoint! >= 0) throw new BotDshOutputLimitError(input.eventId, sessionId, checkpoint!, event.text ?? '', committed, result);
            throw new BotDshTurnFailedError(input.eventId, event.error || lastError || event.text || JSON.stringify(event.reason) || 'Native companion turn failed.', event.text, committed, undefined, result);
          }
          return result;
        }
      }
      throw new Error('Native companion event stream closed before completion.');
    } catch (error) {
      if (input.signal?.aborted) {
        const stop = stopRequested;
        if (stop) {
          let ack: BotDshCancelAck;
          try { ack = await stop; } catch (failure) { throw new BotDshDeliveryUnknownError(failure, 'cancel'); }
          if (ack.result) throw new BotDshAbortAcknowledgedError(ack.result);
          if (ack.accepted === true && ack.paused === true && ack.sessionId === sessionId && ack.eventId === input.eventId) throw new BotDshPauseAcknowledgedError();
        }
        throw error;
      }
      if (terminal || error instanceof BotDshEffectUnknownError || error instanceof BotDshDeliveryUnknownError) throw error;
      if (error && typeof error === 'object' && 'code' in error && error.code === 'BOT_SUSPEND') throw error;
      if (/active turn|active maintenance admission|capacity is occupied|lane is busy/.test(error instanceof Error ? error.message : '')) throw new BotDshLaneBusyError(error instanceof Error ? error.message : undefined);
      throw new BotDshDeliveryUnknownError(error, deliveryStage);
    } finally {
      input.signal?.removeEventListener('abort', abort); streamAbort.abort(); this.active.delete(sessionId); finished(); release?.();
    }
  }

  async cancel(laneId: string): Promise<void> {
    const sessionId = BotDshBrain.sessionId(laneId), active = this.active.get(sessionId);
    if (active) { const release = active.acquireUse(); try { await active.client.request(`/bot/lanes/${sessionId}/cancel`, { eventId: active.eventId }); } finally { release(); } }
  }
  async cancelDurable(input: Omit<BotDshRun, 'prompt' | 'onEvent'>, suspend = false): Promise<BotDshCancelAck> {
    const sessionId = BotDshBrain.sessionId(input.laneId);
    let client: NativeHostClient, release: (() => void) | undefined;
    try { const host = await this.getHost(input.instanceId, input.signal, input.laneId, input.runningOnly ? { runningOnly: true } : undefined); release = this.options.acquireLease?.(host); client = host.client; }
    catch (error) {
      if (input.signal?.aborted || isDshHostUnavailableError(error) || error && typeof error === 'object' && 'code' in error && error.code === 'BOT_HOST_MIGRATION_BLOCKED') throw error;
      // This operation has not inspected or admitted native work yet. Earlier
      // uncertain effects remain gated independently of Host availability.
      throw new DshHostUnavailableError('startup', 'DSH 执行器暂时无法连接，请检查实例后继续原任务。', input.instanceId, error);
    }
    try {
    const previous = this.pendingStops.get(sessionId); if (previous) await previous.promise.catch(() => undefined);
    if (!suspend) try {
      const proof = await client.request<BotDshCancelAck>('/bot/cancel', { sessionId, laneId: input.laneId, eventId: input.eventId, cwd: input.cwd, role: input.role ?? 'brain' }, input.signal);
      if (proof.absent === true) {
        if (proof.sessionId !== sessionId || proof.eventId !== input.eventId) throw new Error('Native absence proof identity changed.');
        if (this.pendingStops.get(sessionId) === previous) this.pendingStops.delete(sessionId);
        return proof;
      }
      if (proof.requiresAttachment !== true) throw new Error('Native cancellation inspection did not prove absence or request reconciliation.');
    } catch (error) {
      if (input.signal?.aborted) throw error;
      // Only an older bridge's explicit missing route uses the compatibility
      // path. Network/inspection errors never become an absence assertion.
      if (!(error && typeof error === 'object' && 'status' in error && error.status === 404)) throw new BotDshDeliveryUnknownError(error, 'cancel');
    }
    try { await client.request('/bot/lanes', { sessionId, laneId: input.laneId, eventId: input.eventId, cwd: input.cwd, system: input.system, audience: input.audience, checkRetiredSessions: input.checkRetiredSessions,
      model: input.model, tools: input.tools, callback: input.callback, role: input.role ?? 'brain',
      workerAccess: input.workerAccess ?? 'scoped', workerTools: input.workerTools, visibleWorkerTools: input.visibleWorkerTools, workspaceTitle: input.workspaceTitle,
      workspaceParent: input.workspaceParent, sessionTitle: input.sessionTitle, cancelIntent: true, suspendIntent: suspend }, input.signal); }
    catch (error) { if (input.signal?.aborted) throw error; throw new BotDshDeliveryUnknownError(error, 'attach'); }
    const stopping = client.request<BotDshCancelAck>(`/bot/lanes/${sessionId}/cancel`, { eventId: input.eventId, ...(suspend ? { suspend: true } : {}) }, input.signal)
      .then(ack => this.stopReceipt(ack, sessionId, input.eventId, suspend));
    const pending: PendingStop = { promise: stopping, input: cancellationInput(input), suspend };
    this.pendingStops.set(sessionId, pending);
    let confirmed = false;
    try {
      const ack = await stopping;
      confirmed = true;
      return ack;
    } catch (error) {
      if (input.signal?.aborted || error instanceof BotDshDeliveryUnknownError) throw error;
      throw new BotDshDeliveryUnknownError(error, 'cancel');
    } finally { if (confirmed && this.pendingStops.get(sessionId) === pending) this.pendingStops.delete(sessionId); }
    } finally { release?.(); }
  }
  async send(laneId: string, input: { eventId?: string; cwd?: string; messageId: string; text: string; mode: 'steer' | 'queue' }): Promise<void> {
    const sessionId = BotDshBrain.sessionId(laneId), active = this.active.get(sessionId);
    const movedOn = !!active && !!input.eventId && active.eventId !== input.eventId;
    const stale = () => Error('当前话题已进入另一轮任务，不能把引导发送给另一轮。');
    if (movedOn && !input.cwd) throw stale();
    const send=async(client:NativeHostClient)=>{
      const result=await client.request<{accepted:boolean}>(`/bot/lanes/${sessionId}/input`,{...input,eventId:input.eventId??active?.eventId});
      if(!result.accepted)throw Object.assign(Error('原任务已经结束，引导未投递；消息仍保留等待处理。'),{code:'BOT_GUIDANCE_NOT_ACCEPTED'});
    };
    if(active && !movedOn){const release=active.acquireUse();try{await send(active.client);}finally{release();}}
    else if(input.eventId)await this.withHost(undefined,undefined,laneId,async host=>{
      if(input.cwd){const proof=await host.client.request<{accepted?:boolean}>('/bot/guidance/check',{...input,laneId,sessionId});
        if(proof.accepted===true)return;if(proof.accepted===false)throw Object.assign(Error('原任务已结束，确认引导未投递。'),{code:'BOT_GUIDANCE_NOT_ACCEPTED'});}
      if (movedOn) throw stale();
      await send(host.client);
    });
    else throw Error('原生任务尚未连接。');
  }
  async compact(input:Omit<BotDshRun,'prompt'|'onEvent'>,requestId:string):Promise<boolean>{
    const sessionId=BotDshBrain.sessionId(input.laneId);
    if(this.active.has(sessionId)||this.openingLanes.has(sessionId))throw new BotDshLaneBusyError('请等待当前会话空闲后压缩。');
    this.openingLanes.add(sessionId);
    try{return await this.withHost(input.instanceId,input.signal,input.laneId,async({client})=>{
      await client.request('/bot/lanes',{...input,signal:undefined,sessionId},input.signal);
      const result=await client.request<{compacted:boolean;error?:string}>(`/bot/lanes/${sessionId}/compact`,{eventId:input.eventId,requestId},input.signal,180000);
      if(result.error)throw Object.assign(Error(result.error),{code:'BOT_COMPACTION_FAILED'});
      return result.compacted;
    });}finally{this.openingLanes.delete(sessionId);}
  }
  async renameTopic(laneId:string,input:{title:string;revision:number;cwd:string}):Promise<void>{
    await this.withHost(undefined,undefined,laneId,async({client})=>{
      await client.request('/bot/topic-title',{...input,laneId,sessionId:BotDshBrain.sessionId(laneId)});
    });
  }
  async topicContext(laneId:string):Promise<BotNativeContext>{
    return this.withHost(undefined,undefined,laneId,async({client})=>botNativeContextSchema.parse(await client.request('/bot/topic-context',{laneId,sessionId:BotDshBrain.sessionId(laneId)})));
  }
  async contextTimeline(laneId:string):Promise<BotDshContextTimeline>{
    return this.withHost(undefined,undefined,laneId,async({client})=>client.request<BotDshContextTimeline>('/bot/context-timeline',{
      laneId,sessionId:BotDshBrain.sessionId(laneId),
    }));
  }
  async nativeTopics(bindings: readonly { laneId: string; cwd: string; instanceId?: string }[], signal: AbortSignal): Promise<BotNativeTopicState[]> {
    // Each lane resolves its own durable Host binding; a runtime switch cannot
    // turn absence on a different Host into a deletion in the original one.
    const groups = new Map<NativeHostClient, { laneId: string; cwd: string; sessionId: string }[]>();
    const hosts = new Map<NativeHostClient, BotDshHost>();
    const resolved = new Map<string, BotDshHost>();
    for (const binding of bindings) {
      signal.throwIfAborted(); const key = binding.instanceId ?? binding.laneId;
      const host = resolved.get(key) ?? await this.options.getHost(binding.instanceId, signal, binding.laneId); resolved.set(key, host);
      hosts.set(host.client, host); const group = groups.get(host.client) ?? [];
      group.push({ laneId: binding.laneId, cwd: binding.cwd, sessionId: BotDshBrain.sessionId(binding.laneId) }); groups.set(host.client, group);
    }
    const states: BotNativeTopicState[] = [];
    for (const [client, items] of groups) {
      const release = this.options.acquireLease?.(hosts.get(client)!);
      try {
        for (let offset = 0; offset < items.length; offset += 200) {
          const chunk = items.slice(offset, offset + 200);
          const result = botNativeTopicStatesSchema.parse(await client.request('/bot/topics', { bindings: chunk }, signal));
          if (result.length !== chunk.length || result.some((row, index) => row.laneId !== chunk[index]!.laneId || row.sessionId !== chunk[index]!.sessionId)) throw Error('Native topic catalogue identity changed.');
          states.push(...result);
        }
      } finally { release?.(); }
    }
    return states;
  }
  async watchTopicContext(laneId:string,onSample:(sample:BotNativeContext)=>void,signal:AbortSignal):Promise<void>{
    return this.withHost(undefined,signal,laneId,async({client})=>{
      for await(const value of client.contextEvents(BotDshBrain.sessionId(laneId),laneId,signal)){
        const sample=botNativeContextSchema.parse(value);
        if(sample.sessionId!==BotDshBrain.sessionId(laneId))throw Error('Native context stream identity changed.');
        signal.throwIfAborted();onSample(sample);
      }
    });
  }
  /** Release a completed encoder/worker from RAM while retaining its native
   * log and durable receipts. Never cancels an active task. */
  async archive(laneId: string, instanceId?: string): Promise<void> {
    const sessionId = BotDshBrain.sessionId(laneId);
    if (this.active.has(sessionId) || this.openingLanes.has(sessionId)) throw new Error('Archive requires a completed native lane.');
    await this.withHost(instanceId, undefined, laneId, async ({ client }) => { await client.request(`/bot/lanes/${sessionId}/archive`, {}); });
  }
  async close(): Promise<void> {
    // Shutdown preserves Inbox/cancel intents for reconciliation. A failed
    // transport stop cannot prevent memory/store/Host cleanup from running.
    await Promise.allSettled([...this.active.entries()].map(async ([sessionId, active]) => {
      let release: (() => void) | undefined;
      try { release = active.acquireUse(); await active.client.request(`/bot/lanes/${sessionId}/cancel`, { eventId: active.eventId, suspend: true }); }
      finally { release?.(); active.stopStream(Object.assign(new Error('The native companion adapter stopped; the durable event remains resumable.'), { code: 'BOT_SUSPEND' })); }
    }));
    await Promise.allSettled([...this.pendingStops.values()].map(stop => stop.promise));
  }
}
