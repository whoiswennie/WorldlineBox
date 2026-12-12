import sharp from 'sharp';
import { BOT_DAILY_CLIP_SECONDS, BOT_PRESENCE_CLIP_SECONDS, type BotPresenceStatus } from '../../shared/companion-bot-media';
import { DailyPresenceReturn } from './presence-return';
import { PresenceSpeechTail } from './presence-speech-tail';

export interface PresenceDailyTarget {
  save(bytes: Uint8Array, from: number, to: number, role?: 'motion' | 'baseline'): Promise<void>;
  saveClip(bytes: Uint8Array, from: number, to: number): Promise<void>;
  observeMessages?(): () => void;
  progress?(): NonNullable<BotPresenceStatus['daily']>;
  busy(): boolean;
}

interface Capture {
  screen(signal: AbortSignal): Promise<Uint8Array>;
  notify(status: BotPresenceStatus): void;
}

/** This clock only samples local evidence. The durable learning queue owns the
 * much slower model schedule and continues after a meeting has ended. */
export class DailyPresence {
  private readonly greeting = new DailyPresenceReturn();
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly initial: ReturnType<typeof setTimeout>;
  private closed = false;
  private work?: AbortController;
  private paused = false;
  private interacting = false;
  private revision = 0;
  private cycle = 1;
  private prior?: Uint8Array;
  private lastSaved?: number;
  private capturedAt?: number;
  private capturing = false;
  private clipRequested = false;
  private clipRequestedAt?: number;
  private readonly speech = new PresenceSpeechTail();
  private speechEndedAt?: number;
  private speechClip = false;
  private sealingSpeech = false;
  private lastVisualClipAt?: number;
  private returnedAt?: number;
  private releaseMessages?: () => void;
  private progress: NonNullable<BotPresenceStatus['daily']> = { pending: 0, organized: 0 };
  private error?: string;

  constructor(private readonly target: PresenceDailyTarget, private readonly capture: Capture) {
    this.initial = setTimeout(() => { void this.sample(); }, 1000);
    this.timer = setInterval(() => { void this.sample(); }, 15_000);
    this.initial.unref();
    this.timer.unref();
  }

  canListen() { return !this.closed && !this.paused && !this.interacting; }

  status(): BotPresenceStatus {
    const recent = this.capturedAt !== undefined && Date.now() - this.capturedAt < 3000;
    return { daily: this.progress, revision: ++this.revision, cycle: this.cycle, capture: this.clipRequested && !this.sealingSpeech ? 'video' : 'screen',
      clipSeconds: this.speechClip ? BOT_PRESENCE_CLIP_SECONDS : BOT_DAILY_CLIP_SECONDS,
      capturePaused: this.paused, waitingForPartner: this.interacting, thinking: false, vision: true, returnedAt: this.returnedAt,
      screenshot: this.capturing ? 'capturing' : recent ? 'just-captured' : undefined, error: this.error };
  }

  speechActivity(voice: boolean) {
    if (this.closed || this.paused || voice && this.target.busy()) return;
    if (voice) this.speechEndedAt = undefined;
    else if (this.speech.active) this.speechEndedAt ??= Date.now();
    this.speech.update(voice, () => {
      if (this.speech.active && !this.clipRequested) this.requestClip(Date.now());
      else if (!this.speech.active && this.clipRequested && this.speechClip && !this.sealingSpeech) {
        this.sealingSpeech = true;
        this.capture.notify(this.status());
      }
    });
  }

  private requestClip(at: number) {
    this.clipRequested = true;
    this.speechClip = this.speech.active;
    this.sealingSpeech = false;
    this.clipRequestedAt = at;
    this.cycle++;
    this.capture.notify(this.status());
  }

  syncActivity(interacting: boolean, idleSeconds: number, systemPaused: boolean) {
    if (this.closed) return;
    this.interacting = interacting;
    const now = Date.now();
    if (systemPaused || interacting) this.speechEndedAt = undefined;
    const quietMs = this.speechEndedAt === undefined ? Infinity : Math.max(0, now - this.speechEndedAt);
    // A hands-free lecture can outlast the OS idle threshold. Only a detected
    // speech interval and the first minute after it qualify as recent activity.
    const listening = !systemPaused && !interacting && (this.speech.active || quietMs < 60_000);
    const idlePause = idleSeconds >= 600 && !listening;
    // Talking pauses screen capture while keeping published words available to
    // the same authorized meeting. A disconnect, lock or idle pause releases it.
    if (systemPaused || idlePause && !interacting) {
      this.releaseMessages?.();
      this.releaseMessages = undefined;
    } else if (!this.releaseMessages && this.target.observeMessages) {
      try { this.releaseMessages = this.target.observeMessages(); }
      catch (error) {
        const message = error instanceof Error ? error.message : '这次陪伴未能接入私聊记录。';
        if (message !== this.error) { this.error = message; this.capture.notify(this.status()); }
      }
    }
    if (systemPaused) this.greeting.away(now);
    const effectiveIdle = listening ? 0 : Math.min(idleSeconds, quietMs / 1000);
    this.returnedAt = systemPaused ? undefined : this.greeting.update(effectiveIdle, interacting || listening, now);
    const paused = systemPaused || interacting || idlePause;
    if (paused === this.paused) return;
    this.paused = paused;
    this.cycle++;
    this.clipRequested = false;
    this.speech.reset();
    this.prior = this.lastSaved = this.capturedAt = undefined;
    this.work?.abort();
    this.capture.notify(this.status());
  }

  async sample() {
    if (this.closed || this.work) return;
    const work = new AbortController();
    this.work = work;
    try {
      if (this.target.progress) this.progress = this.target.progress();
      if (this.paused || this.target.busy()) return;
      if (this.clipRequested) {
        // A timer tick during a healthy clip must not invalidate its upload. Recover a lost renderer reply.
        if (Date.now() - this.clipRequestedAt! < ((this.speechClip ? BOT_PRESENCE_CLIP_SECONDS : BOT_DAILY_CLIP_SECONDS) + 8) * 1000) return;
        this.clipRequested = false;
        this.cycle++;
      }
      if (this.speech.active) { this.requestClip(Date.now()); return; }
      this.capturing = true;
      this.capture.notify(this.status());
      const jpeg = await this.capture.screen(work.signal);
      work.signal.throwIfAborted();
      const fingerprint = await sharp(jpeg).resize(24, 16, { fit: 'fill' }).greyscale().raw().toBuffer();
      work.signal.throwIfAborted();
      const at = Date.now(), prior = this.prior;
      this.capturedAt = at;
      const difference = prior ? fingerprint.reduce((sum, value, i) => sum + Math.abs(value - prior[i]!), 0) / (255 * fingerprint.length) : 0;
      const changed = difference >= .055;
      const previousTime = this.lastSaved;
      const newDay = previousTime === undefined || new Date(at).toDateString() !== new Date(previousTime).toDateString();
      if (!newDay && !changed && at - previousTime < 180_000) return;
      const from = newDay || changed || at - previousTime > 210_000 ? at : previousTime;
      // A first view (also after lock or reconnect) gives later changes context.
      // On its own it says nothing about what the user did.
      if (!changed && from === at) await this.target.save(jpeg, from, at, 'baseline');
      else await this.target.save(jpeg, from, at);
      work.signal.throwIfAborted();
      this.prior = fingerprint;
      this.lastSaved = at;
      this.error = undefined;
      if (!this.clipRequested && changed && (this.lastVisualClipAt === undefined || at - this.lastVisualClipAt >= 300_000)) {
        this.lastVisualClipAt = at;
        this.requestClip(at);
      }
    } catch (error) {
      if (!work.signal.aborted) this.error = error instanceof Error ? error.message : '这次观察未能保存。';
    } finally {
      this.work = undefined;
      this.capturing = false;
      if (!this.closed) this.capture.notify(this.status());
    }
  }

  async putClip(bytes: Uint8Array, from: number, to: number, cycle?: number, sealed = false) {
    if (this.closed && !sealed || this.paused || !this.clipRequested || this.cycle !== cycle || this.target.busy()) return;
    if (bytes[0] !== 0x1a || bytes[1] !== 0x45 || bytes[2] !== 0xdf || bytes[3] !== 0xa3 ||
        !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to <= from
        || to - from > ((this.speechClip ? BOT_PRESENCE_CLIP_SECONDS : BOT_DAILY_CLIP_SECONDS) + 3) * 1000
        || from < this.clipRequestedAt! - 2000 || to > Date.now() + 1000)
      throw Error('陪伴短片格式或时间无效。');
    this.clipRequested = false;
    if (this.speech.active) this.requestClip(Date.now());
    else { this.cycle++; this.capture.notify(this.status()); }
    try {
      await this.target.saveClip(bytes, from, to);
    } catch (error) {
      this.error = error instanceof Error ? error.message : '陪伴短片未能保存。';
      throw error;
    } finally {
      if (!this.closed) this.capture.notify(this.status());
    }
  }

  close() {
    this.closed = true;
    this.speech.reset();
    this.releaseMessages?.();
    this.releaseMessages = undefined;
    this.work?.abort();
    clearTimeout(this.initial);
    clearInterval(this.timer);
  }
}
