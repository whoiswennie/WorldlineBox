import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { open } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';

/** The only queue is the recoverable WebM on disk. Each consumer follows the
 * committed byte count at its own speed, including across long pauses. */
export class RecordingFeed {
  private readonly changes = new EventEmitter();
  private length = 0;
  private ended = false;
  constructor(private readonly file: string) {}

  advance(length: number) { this.length = length; this.changes.emit('change'); }
  end() { this.ended = true; this.changes.emit('change'); }

  private async *read(signal: AbortSignal, watchdog: (active: boolean) => void) {
    const file = await open(this.file, 'r');
    try {
      let position = 0;
      for (;;) {
        signal.throwIfAborted();
        if (position === this.length) {
          if (this.ended) { watchdog(true); return; }
          watchdog(false);
          await once(this.changes, 'change', { signal });
          continue;
        }
        watchdog(true);
        const buffer = Buffer.allocUnsafe(Math.min(256 * 1024, this.length - position));
        const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
        if (!bytesRead) throw Error('录屏源文件意外截断。');
        position += bytesRead;
        yield buffer.subarray(0, bytesRead);
      }
    } finally { await file.close(); }
  }

  async pipe(ffmpeg: string, args: string[], signal: AbortSignal,
    consume: (stdout: AsyncIterable<Buffer>, progress: (consumerBusy?: boolean) => void) => Promise<void>) {
    signal.throwIfAborted();
    const child = spawn(ffmpeg, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const stop = new AbortController();
    const kill = () => { stop.abort(); child.kill(); };
    signal.addEventListener('abort', kill, { once: true });
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false, hasInput = false, consumerBusy = false;
    // A paused recording and backpressure from the shared speech worker are
    // both intentional waits. Only time out a blocked FFmpeg pipe.
    const watchdog = (active: boolean) => {
      hasInput = active;
      clearTimeout(timeout);
      if (hasInput && !consumerBusy) {
        timeout = setTimeout(() => { timedOut = true; kill(); }, 180_000);
        timeout.unref();
      } else timeout = undefined;
    };
    const closed = new Promise<void>((resolve, reject) => {
      child.once('error', () => reject(Error('无法启动 FFmpeg。')));
      child.once('close', code => {
        stop.abort();
        if (code !== 0 || !this.ended) reject(Error('FFmpeg 未完成录屏处理。'));
        else resolve();
      });
    });
    const input = pipeline(this.read(stop.signal, watchdog), child.stdin, { signal: stop.signal });
    const output = consume(child.stdout, (busy = false) => { consumerBusy = busy; watchdog(hasInput); });
    const work = [closed, input, output];
    try {
      await Promise.all(work);
    } catch (error) {
      kill();
      await Promise.allSettled(work);
      signal.throwIfAborted();
      if (timedOut) throw Error('FFmpeg 长时间无进展。', { cause: error });
      throw error;
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', kill);
    }
  }
}

export const recordingPipeInput = [
  '-hide_banner', '-loglevel', 'error', '-nostdin', '-n', '-protocol_whitelist', 'pipe',
  '-threads', '2', '-analyzeduration', '1000000', '-probesize', '1048576', '-f', 'matroska', '-i', 'pipe:0',
];
