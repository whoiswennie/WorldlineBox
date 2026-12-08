import { readFile } from 'node:fs/promises';
import type { PresenceLearningStore } from './presence-learning-store';
import { PresenceMediaDecodeError, type PresenceRecognizer } from './presence-video';

type Sheet = (bytes: Uint8Array, duration: number, signal: AbortSignal) => Promise<Uint8Array>;

/** Drain the oldest durable recording independently of the diary and DSH clocks.
 * Keep a single video in memory; the journal owns the local replay deadline. */
export class PresenceClipWorker {
  private active?: Promise<void>;
  private nextPoll = 0;
  constructor(private readonly store: PresenceLearningStore, private readonly signal: AbortSignal,
    private readonly recognize?: PresenceRecognizer, private readonly sheet?: Sheet, private readonly report?: (error: unknown) => void) {}

  poll(immediate = false) {
    if (immediate) this.nextPoll = 0;
    if (!this.recognize || this.signal.aborted || this.active || Date.now() < this.nextPoll) return;
    this.nextPoll = Date.now() + 30_000;
    this.active = this.process(this.recognize).catch(error => { if (!this.signal.aborted) this.report?.(error); })
      .finally(() => { this.active = undefined; });
  }

  private async process(recognize: PresenceRecognizer) {
    while (!this.signal.aborted) {
      const claim = this.store.claimClip();
      if (!claim) return;
      const lease = new AbortController(), signal = AbortSignal.any([this.signal, lease.signal]);
      const timer = setInterval(() => {
        try { if (!this.store.renewClip(claim)) lease.abort(); } catch (error) { lease.abort(error); }
      }, 15_000);
      timer.unref();
      try {
        let bytes: Buffer;
        try { bytes = await readFile(claim.path, { signal }); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          await this.store.finishClip(claim, { status: 'failed' }); continue;
        }
        const result = await recognize(bytes, 'presence-daily-' + claim.id, signal);
        signal.throwIfAborted();
        const sheet = await this.sheet?.(bytes, (claim.to - claim.from) / 1000, signal).catch(error => {
          if (!signal.aborted) this.report?.(error);
          return undefined;
        });
        signal.throwIfAborted();
        await this.store.finishClip(claim, result, sheet);
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof PresenceMediaDecodeError && error.kind === 'invalid-media')
          await this.store.finishClip(claim, { status: 'failed' });
        else this.store.retryClip(claim);
        this.report?.(error);
      } finally { clearInterval(timer); }
    }
  }

  async drain() { await this.active; }
}
