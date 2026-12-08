import { spawn, type ChildProcess } from 'node:child_process';
import type { LocalSpeechService } from '../local-speech-service';

/** A detector belongs to one active desktop stream. Closing it discards its
 * recurrent state, any pending PCM and the native process together. */
export class PresenceSpeechDetector {
  private readonly controller = new AbortController();
  private child?: ChildProcess;
  private busy = false;
  private retryAt = 0;
  constructor(private readonly speech: Pick<LocalSpeechService, 'presenceVadRuntime'>) {}

  async sample(pcm: Uint8Array): Promise<boolean> {
    if (this.busy || Date.now() < this.retryAt || this.controller.signal.aborted) return false;
    if (pcm.byteLength < 1024 || pcm.byteLength > 16384 || pcm.byteLength % 2) throw Error('无效的电脑音频样本。');
    this.busy = true;
    try {
      if (!this.child) {
        const { worker, ...config } = await this.speech.presenceVadRuntime(this.controller.signal);
        this.controller.signal.throwIfAborted();
        const child = spawn(process.execPath, [worker, JSON.stringify(config)], { windowsHide: true,
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced' });
        this.child = child;
        const lost = () => { if (this.child === child) { this.child = undefined; this.retryAt = Date.now() + 10_000; } };
        child.once('exit', lost);
        child.once('error', lost);
      }
      const child = this.child;
      return await new Promise<boolean>((resolve, reject) => {
        const finish = (reply: unknown) => {
          cleanup();
          if (typeof reply === 'boolean') resolve(reply);
          else reject(Error('电脑人声检测暂时不可用。'));
        };
        const stopped = () => finish(undefined);
        const cleanup = () => {
          clearTimeout(timeout);
          child.off('message', finish).off('exit', stopped).off('error', stopped);
          this.controller.signal.removeEventListener('abort', stopped);
        };
        const timeout = setTimeout(stopped, 8000);
        this.controller.signal.addEventListener('abort', stopped, { once: true });
        child.once('message', finish).once('exit', stopped).once('error', stopped);
        child.send(Buffer.from(pcm), error => { if (error) stopped(); });
      });
    } catch (error) {
      this.child?.kill(); this.child = undefined;
      this.retryAt = Date.now() + 10_000;
      if (this.controller.signal.aborted) return false;
      throw error;
    } finally { this.busy = false; }
  }

  close() {
    this.controller.abort();
    this.child?.kill(); this.child = undefined;
  }
}
