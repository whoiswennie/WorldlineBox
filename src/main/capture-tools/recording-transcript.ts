import { open, rm, type FileHandle } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { CAPTURE_VIDEO_LIMIT_SECONDS, RECORDING_CHAPTER_MS, type RecordingTranscriptState } from '../../shared/capture-tools';
import { speechPcmChunks, type SpeechRecognition } from '../local-speech-audio';
import { type RecordingFeed, recordingPipeInput } from './recording-feed';

export type RecognizeRecording = (pcm: Buffer, signal: AbortSignal) => Promise<SpeechRecognition>;
const sliceSeconds = 8;
const bytesPerMs = 32; // mono 16 kHz signed 16-bit PCM
const silence = Buffer.alloc(sliceSeconds * 1000 * bytesPerMs);
const decode = [...recordingPipeInput, '-map', '0:a:0', '-vn', '-t', String(CAPTURE_VIDEO_LIMIT_SECONDS + 10),
  '-af', 'aresample=16000:async=1:first_pts=0', '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1'];

function timestamp(ms: number, separator = '.') {
  const hms = [3600000, 60000, 1000].map(unit => String(Math.floor(ms / unit) % 60).padStart(2, '0'));
  return hms.join(':') + separator + String(ms % 1000).padStart(3, '0');
}

/** Only the current slice, last caption and one byte range per chapter stay in memory. */
export class RecordingTranscript {
  readonly state: RecordingTranscriptState = { status: 'live', processedMs: 0, lines: 0 };
  private readonly ranges = new Map<number, { start: number; end: number }>();
  private text?: FileHandle;
  private subtitles?: FileHandle;
  private identity?: Stats;
  private position = 0;
  private previousEnd = 0;
  private readonly stop = new AbortController();

  constructor(private readonly stem: string, private readonly changed: () => void) {}

  async run(feed: RecordingFeed, ffmpeg: string | undefined, recognize: RecognizeRecording | undefined,
    waitForSlot: (signal: AbortSignal) => Promise<void>) {
    try {
      if (!ffmpeg || !recognize) throw Error('本地转写不可用。');
      await waitForSlot(this.stop.signal);
      await feed.pipe(ffmpeg, decode, this.stop.signal, async (stdout, progress) => {
        // Resampling fills real timestamp gaps (including a delayed first audio
        // packet). Never add wall time, nominal fragment lengths or rounded cuts.
        let bytes = 0;
        for await (const pcm of speechPcmChunks(stdout, this.stop.signal, sliceSeconds)) {
          progress(true);
          const start = bytes / bytesPerMs;
          bytes += pcm.length;
          const end = bytes / bytesPerMs;
          if (pcm.compare(silence, 0, pcm.length) !== 0) {
            const result = await recognize(pcm, this.stop.signal);
            this.stop.signal.throwIfAborted();
            const spans = result.spans?.length ? result.spans : [{ text: result.text, startSeconds: 0, endSeconds: (end - start) / 1000 }];
            for (const span of spans) {
              const from = Math.max(this.previousEnd, Math.round(start + Math.max(0, span.startSeconds) * 1000));
              const to = Math.min(Math.round(end), Math.max(from + 1, Math.round(start + span.endSeconds * 1000)));
              const line = span.text.replace(/\s+/gu, ' ').trim();
              if (line && to > from) await this.write(from, to, line);
            }
            await this.text?.datasync();
            await this.subtitles?.datasync();
          }
          this.state.processedMs = Math.round(end);
          this.changed();
          progress();
        }
        if (!bytes) throw Error('没有可用音轨。');
      });
      this.state.status = this.state.lines ? 'saved' : 'empty';
    } catch {
      this.state.status = 'failed';
      await this.text?.writeFile('\n[转写中断 · ' + timestamp(this.state.processedMs) + ']\n').catch(() => undefined);
    } finally {
      await Promise.allSettled([this.text?.close(), this.subtitles?.close()]);
      this.changed();
    }
  }

  private async write(from: number, to: number, line: string) {
    if (!this.text || !this.subtitles) {
      this.text = await open(this.stem + '.txt', 'wx', 0o600);
      this.state.textPath = this.stem + '.txt';
      this.identity = await this.text.stat();
      this.subtitles = await open(this.stem + '.srt', 'wx', 0o600);
      this.state.subtitlePath = this.stem + '.srt';
    }
    const chapter = Math.floor(from / RECORDING_CHAPTER_MS);
    const range = this.ranges.get(chapter);
    const heading = range ? '' : (this.position ? '\n' : '') + '第 ' + (chapter + 1) + ' 章 · ' + timestamp(chapter * RECORDING_CHAPTER_MS) + '\n';
    const row = '[' + timestamp(from) + ' – ' + timestamp(to) + '] ' + line + '\n';
    await this.text.writeFile(heading + row);
    const start = range?.start ?? this.position + Buffer.byteLength(heading);
    this.position += Buffer.byteLength(heading + row);
    this.ranges.set(chapter, { start, end: this.position });
    this.state.lines++;
    this.state.latest = line.slice(0, 240);
    this.previousEnd = to;
    await this.subtitles.writeFile(this.state.lines + '\n' + timestamp(from, ',') + ' --> ' + timestamp(to, ',') + '\n' + line + '\n\n');
  }

  async chapter(index: number) {
    const range = this.ranges.get(index);
    if (!range || !this.identity || !this.state.textPath) return '';
    const size = range.end - range.start;
    if (size > 512 * 1024) throw Error('本章过长，请打开转写稿查看。');
    const file = await open(this.state.textPath, 'r');
    try {
      const info = await file.stat();
      if (!info.isFile() || info.ino !== this.identity.ino || info.dev !== this.identity.dev || info.birthtimeMs !== this.identity.birthtimeMs || info.size < range.end)
        throw Error('转写稿已移动或更改。');
      const data = Buffer.alloc(size);
      for (let offset = 0; offset < size;) {
        const { bytesRead } = await file.read(data, offset, size - offset, range.start + offset);
        if (!bytesRead) throw Error('转写稿不完整。');
        offset += bytesRead;
      }
      return data.toString('utf8');
    } finally { await file.close(); }
  }

  abort() { this.stop.abort(); }
  async discard() {
    for (const file of [this.state.textPath, this.state.subtitlePath]) if (file) await rm(file, { force: true });
  }
}
