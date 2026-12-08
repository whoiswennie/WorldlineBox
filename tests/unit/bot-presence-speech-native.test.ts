import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { expect, it } from 'vitest';
import { PresenceClipWorker } from '../../src/main/companion-bot/presence-clip-worker';
import { PresenceLearningStore } from '../../src/main/companion-bot/presence-learning-store';
import { PresenceSpeechDetector } from '../../src/main/companion-bot/presence-speech-detector';
import { presenceClipSheet, recognizePresenceAudio } from '../../src/main/companion-bot/presence-video';
import { BotStore } from '../../src/main/companion-bot/store';
import { LocalSpeechService } from '../../src/main/local-speech-service';

const resources = path.resolve('resources');
const ffmpeg = path.join(resources, 'ffmpeg', process.platform + '-' + process.arch, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
const fixture = path.resolve('tests/fixtures/media/sensevoice-zh.wav');
const native = it.skipIf(!existsSync(path.join(resources, 'speech-models', 'silero_vad.onnx')));
const encode = promisify(execFile);

it.skipIf(!existsSync(ffmpeg))('extracts readable motion panels from real WebM pixels and preserves narrow source aspect ratios',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'presence-sheet-'));
  try {
    for(const fixture of [{size:'1920x1080',width:1600,height:900},{size:'160x240',width:160,height:240}]) {
      const file=path.join(root,fixture.size+'.webm');
      await encode(ffmpeg,['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=size='+fixture.size+':rate=4','-t','3',
        '-an','-c:v','libvpx','-threads','2','-deadline','realtime',file],{windowsHide:true});
      const sheet=await presenceClipSheet(ffmpeg,await readFile(file),3,new AbortController().signal);
      const info=await sharp(sheet).metadata();
      expect(info.height).toBe(fixture.height);
      expect(info.width / fixture.width).toBeGreaterThanOrEqual(2);
      expect(info.width % fixture.width).toBe(0);
    }
  } finally { await rm(root,{recursive:true,force:true}); }
},30_000);

native('detects ongoing speaker speech before the utterance ends, ignoring silence and a steady tone', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'presence-vad-'));
  const service = new LocalSpeechService({ root, resources, appPath: process.cwd() });
  const detector = new PresenceSpeechDetector(service);
  try {
    const tone = Buffer.alloc(5120);
    for (let i = 0; i < tone.length / 2; i++) tone.writeInt16LE(Math.round(Math.sin(i * 2 * Math.PI * 500 / 16000) * 15000), 2 * i);
    for (let i = 0; i < 10; i++) expect(await detector.sample(tone)).toBe(false);
    const wave = await readFile(fixture);
    const start = wave.indexOf('data') + 8;
    let firstDetected = -1;
    for (let at = start; at + 5120 <= wave.length; at += 5120) {
      if (await detector.sample(wave.subarray(at, at + 5120)) && firstDetected < 0) firstDetected = at;
    }
    expect(firstDetected).toBeGreaterThanOrEqual(start);
    expect(firstDetected - start).toBeLessThan(3 * 32000);
    let stillSpeaking = true;
    for (let i = 0; i < 12; i++) stillSpeaking = await detector.sample(Buffer.alloc(5120));
    expect(stillSpeaking).toBe(false);
  } finally { detector.close(); await service.close(); await rm(root, { recursive: true, force: true }); }
}, 30_000);

it.skipIf(!existsSync(ffmpeg) || !existsSync(path.join(resources, 'speech-models', 'model.int8.onnx')))(
  'transcribes a committed WebM after restart before diary time and classifies missing, damaged and silent audio', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'presence-video-asr-'));
    const service = new LocalSpeechService({ root, resources, appPath: process.cwd() });
    const db = path.join(root, 'journal.sqlite'), directory = path.join(root, 'clips');
    let store = new BotStore(db);
    const scope = { companionId: 'test', securityDomainId: 'domain', conversationId: 'private' };
    const at = new Date(2026, 11, 7, 14).getTime();
    const controller = new AbortController();
    const webm = async (name: string, audio: string[], duration: number) => {
      const file = path.join(root, name + '.webm');
      await encode(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=black:s=160x90:r=2',
        ...audio, '-t', String(duration), '-c:v', 'libvpx', '-threads', '1', '-c:a', 'libopus', file], { windowsHide: true });
      return readFile(file);
    };
    try {
      let journal = new PresenceLearningStore(store, directory);
      const voice = await webm('voice', ['-i', fixture], 5.592);
      await journal.enqueueClip(scope, voice, at, at + 5592);
      await journal.enqueueClip(scope, await webm('muted', ['-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono'], 1), at + 6000, at + 7000);
      await journal.enqueueClip(scope, await webm('no-track', [], 1), at + 8000, at + 9000);
      await journal.enqueueClip(scope, Buffer.alloc(80, 1), at + 10000, at + 11000);
      store.close(); store = new BotStore(db); journal = new PresenceLearningStore(store, directory);
      const worker = new PresenceClipWorker(journal, controller.signal,
        (bytes, id, signal) => recognizePresenceAudio(ffmpeg, bytes, service, id, signal),
        (bytes, seconds, signal) => presenceClipSheet(ffmpeg, bytes, seconds, signal));
      worker.poll(true); await worker.drain();
      const { items } = journal.transcripts(scope, '2026-12-07');
      expect(items.map(item => item.status)).toEqual(expect.arrayContaining(['ready', 'silent', 'no-audio', 'failed']));
      const words = items.filter(item => item.status === 'ready');
      expect(words.map(item => item.text).join('')).toMatch(/[\u4e00-\u9fff]{2,}/);
      for (const item of words) {
        expect(item.startSeconds).toBeGreaterThanOrEqual(0);
        expect(item.endSeconds).toBeGreaterThan(item.startSeconds!);
        expect(item.to).toBeLessThanOrEqual(at + 5592);
      }
      expect(journal.claim(at + 12000)).toBeUndefined();
    } finally { controller.abort(); await service.close(); store.close(); await rm(root, { recursive: true, force: true }); }
  }, 75_000);
