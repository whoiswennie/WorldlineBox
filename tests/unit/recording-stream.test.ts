import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RecordingStore } from '../../src/main/capture-tools/recording-store';
import { LocalSpeechService } from '../../src/main/local-speech-service';
import type { RecognizeRecording } from '../../src/main/capture-tools/recording-transcript';

const ffmpeg = process.env.WORLDLINEBOX_FFMPEG_PATH ?? path.resolve('resources/ffmpeg', process.platform === 'win32' ? 'win32-x64/ffmpeg.exe' : 'linux-x64/ffmpeg');
const ffprobe = path.join(path.dirname(ffmpeg), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
const run = promisify(execFile);
let directory: string, store: RecordingStore;
async function fixture(recognize: RecognizeRecording, seconds = 20, wave?: string) {
  directory = await mkdtemp(path.join(tmpdir(), 'wlb-recording-stream-'));
  const file = path.join(directory, 'fixture.webm');
  await run(ffmpeg, ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'testsrc2=size=96x64:rate=4',
    ...(wave ? ['-itsoffset', '1', '-i', wave] : ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000']),
    '-t', String(seconds), '-c:a', 'libopus', '-c:v', 'libvpx', '-g', '8', '-b:v', '100k', '-live', '1', file],
  { windowsHide: true, timeout: 30000 });
  store = new RecordingStore({ downloadPath: directory, getFfmpeg: () => ffmpeg, changed() {}, recognize });
  return readFile(file);
}
afterEach(async () => {
  await store?.shutdown();
  if (directory) await rm(directory, { recursive: true, force: true });
});

describe.skipIf(!existsSync(ffmpeg) || !existsSync(ffprobe))('live recording fragments and captions', () => {
  it('commits fragments and timed text before stop and keeps the same clock beyond five minutes', async () => {
    const lengths: number[] = [];
    const data = await fixture(async pcm => {
      lengths.push(pcm.length);
      const text = '句子 ' + lengths.length;
      return { text, spans: [{ text, startSeconds: .125, endSeconds: .625 }] };
    }, 314.5);
    const id = await store.prepare('mp4', '720p', true);
    await store.append(id, 0, data.subarray(0, 1));
    const split = Math.floor(data.length / 3);
    await store.append(id, 1, data.subarray(1, split));
    await vi.waitFor(() => expect(store.state()?.transcript?.lines).toBeGreaterThan(1), { timeout: 10000 });
    expect(store.state()?.transcript?.status).toBe('live');
    const part = (await readdir(directory)).find(name => name.endsWith('.mp4.part'))!;
    await vi.waitFor(async () => expect((await stat(path.join(directory, part))).size).toBeGreaterThan(10000), { timeout: 10000 });
    await vi.waitFor(async () => {
      const fragment = await readFile(path.join(directory, part));
      expect(fragment.includes(Buffer.from('moof'))).toBe(true);
    }, { timeout: 8000 });
    store.pause(id, true); store.pause(id, false);
    await store.append(id, 2, data.subarray(split));
    const output = await store.finish(id);
    await vi.waitFor(() => expect(store.state()?.transcript?.status).toBe('saved'), { timeout: 15000 });
    expect(Math.max(...lengths)).toBeLessThanOrEqual(8 * 32000);
    expect(lengths.at(-1)).toBeLessThan(8 * 32000);
    expect(lengths.reduce((a, b) => a + b, 0) / 32000).toBeCloseTo(314.5, 1);
    expect(await store.chapter(id, 0)).toContain('[00:00:00.125 – 00:00:00.625] 句子 1\n');
    const second = await store.chapter(id, 1);
    expect(second).toContain('[00:05:04.125 – 00:05:04.625] 句子 39\n');
    expect(second).not.toContain('00:04:');
    const stem = output.path.slice(0, -4);
    const text = await readFile(stem + '.txt', 'utf8'), subtitles = await readFile(stem + '.srt', 'utf8');
    expect(text).toContain('第 2 章 · 00:05:00.000');
    expect(subtitles).toContain('39\n00:05:04,125 --> 00:05:04,625\n句子 39\n\n');
    expect(subtitles).toContain('句子 40');
    const probe = await run(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', output.path], { windowsHide: true });
    expect(Number(JSON.parse(probe.stdout).format.duration)).toBeCloseTo(314.5, 1);
    await run(ffmpeg, ['-v', 'error', '-xerror', '-ss', '305', '-i', output.path, '-f', 'null', '-'], { windowsHide: true });
    await vi.waitFor(async () => expect((await readdir(directory)).some(name => name.endsWith('.part'))).toBe(false));
  });

  it('saves video independently of slow recognition and isolates an inference failure', async () => {
    let fail!: () => void;
    const stalled = new Promise<never>((_, reject) => { fail = () => reject(Error('model unavailable')); });
    const recognize = vi.fn(async () => stalled);
    const data = await fixture(recognize);
    const id = await store.prepare('webm', undefined, true);
    await store.append(id, 0, data);
    await vi.waitFor(() => expect(recognize).toHaveBeenCalledTimes(1), { timeout: 10000 });
    const output = await store.finish(id);
    expect(store.state()).toMatchObject({ status: 'saved', transcript: { status: 'live' } });
    fail();
    await vi.waitFor(() => expect(store.state()?.transcript?.status).toBe('failed'));
    expect(store.state()?.status).toBe('saved');
    expect((await stat(output.path)).size).toBeGreaterThan(0);
  });

  it('keeps a third recording on disk until a decoder is free and never publishes a previous transcript as current', async () => {
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const recognize = vi.fn(async () => { await wait; return { text: '后续转写' }; });
    const data = await fixture(recognize, 3);
    const files: string[] = [];
    try {
      for (let i = 0; i < 3; i++) {
        const id = await store.prepare('webm', undefined, true);
        await store.append(id, 0, data);
        files.push((await store.finish(id)).path.slice(0, -5) + '.txt');
      }
      await vi.waitFor(() => expect(recognize).toHaveBeenCalledTimes(2), { timeout: 5000 });
      expect(store.state()?.transcript?.status).toBe('live');
    } finally { release(); }
    await vi.waitFor(() => expect(store.state()?.transcript?.status).toBe('saved'), { timeout: 10000 });
    expect(store.state()?.transcript?.textPath).toBe(files[2]);
    await vi.waitFor(async () => {
      for (const file of files) expect(await readFile(file, 'utf8')).toContain('后续转写');
    });
  });

  it('switches a slow MP4 export to indexed WebM without restarting recognition', async () => {
    const recognize = vi.fn(async () => ({ text: '测试' }));
    const data = await fixture(recognize);
    const id = await store.prepare('mp4', undefined, true);
    await store.append(id, 0, data);
    const finishing = store.finish(id);
    store.saveAsWebm(id);
    const output = await finishing;
    expect(output.path).toMatch(/\.webm$/u);
    expect(store.state()?.format).toBe('webm');
    await vi.waitFor(() => expect(store.state()?.transcript?.status).toBe('saved'), { timeout: 10000 });
    expect(recognize).toHaveBeenCalledTimes(3);
    expect(await readdir(directory)).not.toContainEqual(expect.stringContaining('.mp4.part'));
  });

  it('aborts live pipes and removes both sidecars on cancellation', async () => {
    const data = await fixture(async () => ({ text: '测试' }));
    const id = await store.prepare('mp4', undefined, true);
    await store.append(id, 0, data);
    await vi.waitFor(() => expect(store.state()?.transcript?.lines).toBeGreaterThan(0), { timeout: 10000 });
    await store.cancel(id);
    expect(await readdir(directory)).toEqual(['fixture.webm']);
  });

  const sample = path.resolve('tests/fixtures/media/sensevoice-zh.wav');
  it.skipIf(!existsSync(sample) || !existsSync('resources/speech-models/model.int8.onnx') || !existsSync('node_modules/sherpa-onnx-node'))(
    'recognizes the pinned Chinese fixture with the resident CPU model, including the delayed audio start', async () => {
      const data = await fixture((pcm, signal) => speech.transcribeRecordingPcm(pcm, signal), 7, sample);
      const speech = new LocalSpeechService({ root: directory, appPath: process.cwd(), resources: path.resolve('resources'),
        fetchFn: async () => { throw Error('Test expects local assets'); } });
      try {
        const id = await store.prepare('webm', undefined, true);
        await store.append(id, 0, data);
        await store.finish(id);
        await vi.waitFor(() => expect(store.state()?.transcript?.status).not.toBe('live'), { timeout: 30000 });
        expect(store.state()?.transcript?.status).toBe('saved');
        expect(store.state()?.transcript?.processedMs).toBeGreaterThan(6500);
        expect(await store.chapter(id, 0)).toContain('9');
      } finally { await speech.close(); }
    });
});
