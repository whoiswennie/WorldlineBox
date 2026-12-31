import { randomUUID } from 'node:crypto';
import type { BotAppId } from '../../shared/companion-apps';
import type { BotAppStep } from '../../shared/companion-app-workbench';
import type { BotRequest } from '../../shared/companion-bot';
import type { BotStore } from './store';
import type { BotEvent } from './types';
import type { BotToolCall } from './tool-server';
import { appOutcome, appResults, appStep } from './app-presentation';

export interface AppObserver {
  pointer?(x: number, y: number): void;
  page(capture: (large: boolean) => Promise<string | undefined>, tabId?: string): void;
  results(result: unknown): void;
}
type FrameRequest = Extract<BotRequest, { type: 'app.frame' }>;
interface LiveStep {
  room: string;
  event?: BotEvent;
  step: BotAppStep;
  capture?: Parameters<AppObserver['page']>[0];
  inFlight?: Promise<string | undefined>;
}
const key = (messageId: string) => 'app-workbench:' + messageId;

// Group by reply, never by companion alone. A companion can have several topics
// running concurrently, with parallel calls even within one reply.
export class AppWorkbench {
  private readonly turns = new Map<string, LiveStep[]>();
  constructor(private readonly store: BotStore, private readonly changed: (room: string) => void,
    private readonly report: (error: unknown) => void,
    private readonly mirror?: (event:BotEvent,step:BotAppStep)=>void) {}

  private saved(messageId: string): BotAppStep[] {
    try {
      const raw = this.store.getMetadata(key(messageId));
      const data = raw && JSON.parse(raw);
      return Array.isArray(data) ? data as BotAppStep[] : [];
    } catch (error) { this.report(error); return []; }
  }
  snapshot(messageId: string, running: boolean) {
    const current = this.turns.get(messageId);
    if (!current) return this.saved(messageId);
    return current.map(({ step }) => !running && step.status === 'running' ? { ...step, status: 'cancelled' as const } : step);
  }

  // The UI cannot request arbitrary tabs. The native call grants a short-lived
  // source, and we re-check ownership after awaiting a potentially slow frame.
  async frame(input: FrameRequest) {
    const entry = this.turns.get(input.messageId)?.find(item => item.step.id === input.stepId);
    if (!entry?.capture) return;
    const capture = entry.capture;
    entry.inFlight ??= capture(input.large).catch(() => undefined).finally(() => { entry.inFlight = undefined; });
    const result = await entry.inFlight;
    if (entry.capture === capture && this.turns.get(input.messageId)?.includes(entry)) return result;
  }

  revoke(room: string, app: BotAppId) {
    for (const rows of this.turns.values()) {
      for (const row of rows) if (row.room === room && row.step.app === app) row.capture = undefined;
    }
  }

  release(messageId: string) {
    const rows = this.turns.get(messageId);
    this.turns.delete(messageId);
    if (!rows?.some(item => item.step.status === 'running')) return;
    // A worker may exit without waiting for a pending tool's cancellation.
    const finishedAt = Date.now();
    const closed = rows.map(({step,event}) => {
      if (step.status !== 'running') return step;
      const cancelled = {...step,status:'cancelled' as const,finishedAt};
      try { if (event) this.mirror?.(event,cancelled); } catch (error) { this.report(error); }
      return cancelled;
    });
    try { this.store.setMetadata(key(messageId), JSON.stringify(closed)); }
    catch (error) { this.report(error); }
  }

  begin(event: BotEvent, app: BotAppId, call: BotToolCall, startedAt: number) {
    const id = event.replyMessageId;
    const room = event.conversationId;
    const rows: LiveStep[] = this.turns.get(id) ?? this.saved(id).map(step => ({ room, step }));
    const entry: LiveStep = { room, event, step: appStep(randomUUID(), app, call, startedAt) };
    for (const old of rows) if (old.step.app === app && old.step.status !== 'running') old.capture = undefined;
    rows.push(entry);
    this.turns.set(id, rows);
    const changed = () => {
      try { this.mirror?.(event,entry.step); } catch (error) { this.report(error); }
      this.changed(event.conversationId);
    };
    const observe = (fn: () => void) => {
      if (this.turns.get(id) !== rows || entry.step.status !== 'running') return;
      try { fn(); changed(); } catch (error) { this.report(error); }
    };
    const observer: AppObserver = {
      pointer: (x, y) => observe(() => {
        if (x >= 0 && y >= 0 && x <= 1 && y <= 1) entry.step = { ...entry.step, pointer: { x, y } };
      }),
      page: (capture, tabId) => observe(() => {
        entry.capture = capture;
        entry.step = { ...entry.step, tabId };
      }),
      results: result => observe(() => { entry.step = { ...entry.step, ...appResults(entry.step, call, result) }; }),
    };
    const finish = (result: unknown, failed = false, cancelled = false) => observe(() => {
      const status = appOutcome(result, failed, cancelled);
      if (status.status !== 'done' || app !== 'browser' || rows.findLast(r => r.step.app === app) !== entry) entry.capture = undefined;
      const previous = entry.step;
      entry.step = { ...previous, ...status, finishedAt: Date.now() };
      if (!failed && !cancelled) {
        const data = appResults(entry.step, call, result);
        // Early music results include the album art omitted from the model receipt.
        if (!previous.items?.length) entry.step = { ...entry.step, ...data };
        else if (data.cardId) entry.step.cardId = data.cardId;
      }
      // Bound transcript and IPC cost. Keep recent steps for EACH app, even
      // after a long series of browser interactions. Never serialize frame sources.
      const completed = rows.filter(r => r.step.app === app && r.step.status !== 'running');
      for (const old of completed.slice(0, -12)) rows.splice(rows.indexOf(old), 1);
      const recent = completed.slice(-12).reverse();
      let remaining = 72;
      for (const [index, row] of recent.entries()) {
        const items = row.step.items;
        if (!items) continue;
        const keep = Math.min(items.length, remaining - (recent.length - index - 1));
        if (keep < items.length) row.step = { ...row.step, items: items.slice(0, keep) };
        remaining -= keep;
      }
      this.store.setMetadata(key(id), JSON.stringify(rows.filter(r => r.step.status !== 'running').map(r => r.step)));
    });
    changed();
    return { observer, finish };
  }
}
