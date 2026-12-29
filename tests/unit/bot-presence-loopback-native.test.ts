import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { _electron as electron } from '@playwright/test';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { LivePresenceTranscripts } from '../../src/main/companion-bot/live-presence-transcripts';
import { PresenceSpeechDetector } from '../../src/main/companion-bot/presence-speech-detector';
import { recognizePresenceAudio } from '../../src/main/companion-bot/presence-video';
import { BotStore } from '../../src/main/companion-bot/store';
import { LocalSpeechService } from '../../src/main/local-speech-service';
import { abortable } from '../../src/main/companion-bot/abortable';
import type { createPresenceListeningStream } from '../../src/renderer/companion-bot/presence-listening-stream';
import { BOT_PRESENCE_PREROLL_MS } from '../../src/shared/companion-bot-media';

const resources = path.resolve('resources');
const ffmpeg = path.join(resources,'ffmpeg',process.platform + '-' + process.arch, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
const wav = path.resolve('tests/fixtures/media/sensevoice-zh.wav');

it.skipIf(!existsSync(ffmpeg) || !existsSync(path.join(resources,'speech-models','model.int8.onnx')))(
  'records a real browser AV stream on native Silero detection and recovers its timestamped SenseVoice transcript after restart', async () => {
    const root = await mkdtemp(path.join(tmpdir(),'bot-loopback-')), setup = path.join(root,'main.cjs');
    const directory = path.join(root,'presence-live-media'), database = path.join(root,'bot.sqlite');
    const speech = new LocalSpeechService({ root, resources, appPath: process.cwd() });
    const detector = new PresenceSpeechDetector(speech);
    const moduleDir = path.resolve('src/renderer/companion-bot');
    const source = (await readFile(path.join(moduleDir,'presence-listening-stream.ts'),'utf8'))
      .replace("import pcmModule from './presence-pcm-worklet.js?url&no-inline';","const pcmModule = '/pcm-worklet.js';");
    const js = ts.transpile(source, { module:ts.ModuleKind.ESNext, target:ts.ScriptTarget.ES2023 });
    const routes: Record<string,[string,string|Buffer]> = {
      '/presence-test':['text/html','<meta charset="utf-8"><title>Presence stream test</title><script type="module">import {createPresenceListeningStream} from "/src/renderer/companion-bot/presence-listening-stream.ts"; window.listenToDisplay = createPresenceListeningStream;</script>'],
      '/src/renderer/companion-bot/presence-listening-stream.ts':['text/javascript',js],
      '/src/shared/companion-bot-media':['text/javascript','export const BOT_PRESENCE_PREROLL_MS=' + BOT_PRESENCE_PREROLL_MS],
      '/pcm-worklet.js':['text/javascript',await readFile(path.join(moduleDir,'presence-pcm-worklet.js'))],
      '/tests/fixtures/media/sensevoice-zh.wav':['audio/wav',await readFile(wav)],
    };
    const server = createServer((request,response) => {
      const route = routes[request.url ?? '']; if (!route) { response.writeHead(404).end(); return; }
      response.writeHead(200,{'Content-Type':route[0]}).end(route[1]);
    });
    let app: Awaited<ReturnType<typeof electron.launch>> | undefined, store: BotStore | undefined, queue: LivePresenceTranscripts | undefined;
    try {
      await new Promise<void>(done => server.listen(0,'127.0.0.1',done));
      const host = 'http://127.0.0.1:' + (server.address() as {port:number}).port + '/';
      await writeFile(setup, `const {app,BrowserWindow}=require('electron');
        app.setPath('userData',${JSON.stringify(path.join(root,'profile'))});
        app.whenReady().then(()=>{const w=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false}});
          w.loadURL(${JSON.stringify(host + 'presence-test')});});`);
      const env = Object.fromEntries(Object.entries(process.env).filter(([key,value]) => key !== 'ELECTRON_RUN_AS_NODE' && typeof value === 'string')) as Record<string,string>;
      const exe = (await readFile(path.resolve('node_modules/electron/path.txt'),'utf8')).trim();
      app = await electron.launch({ executablePath:path.resolve('node_modules/electron/dist',exe), args:[setup,'--autoplay-policy=no-user-gesture-required'], env, timeout:20_000 });
      const page = await app.firstWindow({ timeout:10_000 }); await page.waitForURL('**/presence-test',{timeout:5000});
      await page.waitForFunction(() => 'listenToDisplay' in window,undefined,{ timeout:5000 });
      await page.exposeFunction('detect', (bytes: number[]) => detector.sample(Uint8Array.from(bytes)));
      const recorded = await abortable(page.evaluate(async () => {
        const create = (window as unknown as { listenToDisplay: typeof createPresenceListeningStream }).listenToDisplay;
        const context = new AudioContext(), destination = context.createMediaStreamDestination(), source = context.createBufferSource();
        const wave = await (await fetch('/tests/fixtures/media/sensevoice-zh.wav')).arrayBuffer();
        source.buffer = await context.decodeAudioData(wave); source.connect(destination); await context.resume();
        const canvas = document.createElement('canvas'); canvas.width = 2560; canvas.height = 1440;
        const draw = canvas.getContext('2d')!;
        const paint = setInterval(() => {
          draw.fillStyle = spokenAt ? '#f00' : '#0f0'; draw.fillRect(0,0,canvas.width,canvas.height);
          draw.fillStyle='#000'; draw.fillRect(32,32,256,64);
          draw.fillStyle='#fff';
          for(let x=32;x<288;x+=4) draw.fillRect(x,32,2,64);
        },80);
        const visual = canvas.captureStream(8);
        const input = new MediaStream([...visual.getTracks(), ...destination.stream.getTracks()]);
        const chunks: Blob[] = []; let recorder: MediaRecorder | undefined, firstDetected = 0, spokenAt = 0, blocks = 0, tested = 0;
        const detect = (window as unknown as { detect(data:number[]):Promise<boolean> }).detect;
        let failure: unknown;
        let currentFrames=0, maxFrames=0;
        const RealFrame=VideoFrame;
        window.VideoFrame=class extends RealFrame {
          constructor(...args: [CanvasImageSource,VideoFrameInit?]) {
            super(...args);
            currentFrames++; maxFrames=Math.max(maxFrames,currentFrames);
          }
          override close() { super.close(); currentFrames--; }
        } as typeof VideoFrame;
        const listener = await create(document,input,async pcm => {
          if (pcm.length !== 5120) throw Error('Wrong sample format');
          blocks++;
          const voice = await detect(Array.from(pcm)); tested++;
          if (!voice || recorder) return;
          firstDetected = performance.now();
          listener.recording(true);
          recorder = new MediaRecorder(listener.stream,{mimeType:'video/webm;codecs=vp8,opus'});
          recorder.ondataavailable = event => chunks.push(event.data);
          recorder.start(250);
        }, error => { failure = error; });
        try {
          listener.listen(true);
          const deadline = performance.now() + 10_000;
          while (tested < 11 && performance.now() < deadline) await new Promise(done => setTimeout(done,80));
          if (tested < 11) throw Error('The test stream did not warm its local VAD');
          spokenAt = performance.now(); source.start();
          await new Promise<void>(done => { source.onended = () => done(); });
          if (!recorder || failure) throw Error('Speaker recording failed: ' + String(failure));
          const draining = listener.drain(); input.getTracks().forEach(track => track.stop()); await draining;
          const finished = new Promise<void>(done => { recorder!.onstop = () => done(); }); recorder.stop(); await finished;
          listener.recording(false); listener.listen(false);
          const before = blocks; await new Promise(done => setTimeout(done,400));
          if (blocks !== before || input.getTracks().some(track => track.enabled)) throw Error('Monitoring continued after pause');
          return { bytes:Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer())), delay:firstDetected - spokenAt, maxFrames,currentFrames };
        } finally { listener.close(); clearInterval(paint); input.getTracks().forEach(track => track.stop()); await context.close(); }
      }),AbortSignal.timeout(30_000));
      expect(recorded.delay).toBeGreaterThan(0); expect(recorded.delay).toBeLessThan(1280);
      expect(recorded.maxFrames).toBeGreaterThan(1);
      expect(recorded.maxFrames).toBeLessThanOrEqual(5);
      expect(recorded.currentFrames).toBe(0);
      const bytes = Uint8Array.from(recorded.bytes);
      expect(Array.from(bytes.subarray(0,4))).toEqual([26,69,223,163]);
      const file = path.join(root,'fixture.webm'); await writeFile(file,bytes);
      const pixel = async (seconds:number) => (await promisify(execFile)(ffmpeg,['-v','error','-i',file,'-ss',String(seconds),'-frames:v','1',
        '-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{encoding:'buffer',windowsHide:true})).stdout;
      const preSpeech = Math.max(0,Math.min(.16,(BOT_PRESENCE_PREROLL_MS - recorded.delay)/1000 - .2));
      const firstFrame = await pixel(preSpeech), speakingFrame = await pixel(2.5);
      expect({first:[...firstFrame],speaking:[...speakingFrame],delay:recorded.delay}).toMatchObject({
        first:[expect.any(Number),expect.toSatisfy((value:number) => value>190),expect.any(Number)],
        speaking:[expect.toSatisfy((value:number) => value>190),expect.any(Number),expect.any(Number)],
      });
      const detail = (await promisify(execFile)(ffmpeg,['-v','error','-i',file,'-ss',String(preSpeech),'-frames:v','1',
        '-vf','crop=128:8:32:64','-pix_fmt','gray','-f','rawvideo','pipe:1'],{encoding:'buffer',windowsHide:true})).stdout;
      const contrast = detail.reduce((sum,value,x)=>sum+(x%4<2?value:-value),0)*2/detail.length;
      expect(contrast).toBeGreaterThan(180);
      const at = Date.now();
      store = new BotStore(database);
      queue = new LivePresenceTranscripts(store,directory);
      const [id,repeated] = await Promise.all([queue.accept('companion','direct',bytes,at-7000,at),queue.accept('companion','direct',bytes,at-7000,at)]);
      expect(repeated).toBe(id);
      await queue.close(); store.close(); store = new BotStore(database);
      const recognize = vi.fn((bytes: Uint8Array,id:string,signal:AbortSignal) => recognizePresenceAudio(ffmpeg,bytes,speech,id,signal));
      queue = new LivePresenceTranscripts(store,directory,recognize);
      const result = await queue.wait(id,AbortSignal.timeout(45_000));
      expect(result?.status).toBe('ready');
      const words = result!.segments.map(s => s.text).join('');
      expect(words).toMatch(/[\u4e00-\u9fff]{2}/);
      // Compare the first spoken words to the original recording, not just any
      // later sentence that happened to survive the voice detector's latency.
      const plain = (value:string) => value.replace(/[^\p{Letter}\p{Number}]/gu,'');
      expect(plain(words)).toMatch(/^开[放饭]时间.*早上[9九]点.*下午[5五]点/);
      for (const segment of result!.segments) expect(segment.endSeconds).toBeGreaterThan(segment.startSeconds);
      expect(await queue.wait(id,AbortSignal.timeout(1000))).toEqual(result); expect(recognize).toHaveBeenCalledOnce();
      expect(queue.list('other','direct').transcripts).toEqual([]);
      expect(queue.list('companion','direct').transcripts[0]?.segments).toEqual(result!.segments);
      // Poll the durable cleanup acknowledgement. A recursive directory scan
      // queued behind other native I/O isn't a measure of cleanup latency.
      const reopened = store;
      await vi.waitFor(() => {
        const receipt = reopened.taskTransaction(sql => sql.prepare(
          'SELECT state,raw FROM bot_presence_live_transcripts WHERE id=?'
        ).get(id));
        expect(receipt).toEqual({ state: 'ready', raw: 0 });
      }, { timeout: 5000 });
      const files = await readdir(directory, { recursive: true });
      expect(files.filter(file => /\.webm(?:\.part)?$/u.test(file))).toEqual([]);
      await queue.clear('companion','direct'); expect(queue.list('companion','direct').transcripts).toEqual([]);
    } finally {
      detector.close(); await queue?.close(); store?.close(); await speech.close();
      if (app) {
        try { await abortable(app.close(),AbortSignal.timeout(5000)); }
        catch { app.process().kill(); }
      }
      server.closeAllConnections(); server.close();
      await rm(root,{recursive:true,force:true,maxRetries:5});
    }
  },100_000);
