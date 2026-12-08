import pcmModule from './presence-pcm-worklet.js?url&no-inline';
import { BOT_PRESENCE_PREROLL_MS } from '../../shared/companion-bot-media';

const delaySeconds = BOT_PRESENCE_PREROLL_MS / 1000;
const blockMs = 160;

/** The source is the explicitly shared display with system loopback. A short
 * local delay puts the start of speech before the detector's decision on both
 * recorded tracks. Only the recorder output can outlive the rolling window. */
export async function createPresenceListeningStream(doc: Document, source: MediaStream,
  receive: (pcm: Uint8Array<ArrayBuffer>) => Promise<void>, fail: (error: unknown) => void) {
  const audio = new AudioContext({ sampleRate: 16000 });
  const video = doc.createElement('video'), output = doc.createElement('canvas');
  const settings = source.getVideoTracks()[0]!.getSettings();
  output.width = settings.width || 1024; output.height = settings.height || 576;
  const draw = output.getContext('2d', { alpha: false })!;
  const recordingVideo = output.captureStream(0);
  const track = recordingVideo.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
  track.contentHint = 'detail';
  const destination = audio.createMediaStreamDestination();
  const trackAudio = destination.stream.getAudioTracks()[0]!;
  const stream = new MediaStream([track,trackAudio]);
  video.muted = true; video.playsInline = true;
  video.srcObject = new MediaStream(source.getVideoTracks());
  const original = audio.createMediaStreamSource(new MediaStream(source.getAudioTracks()));
  const silence = audio.createGain(); silence.gain.value = 0; silence.connect(audio.destination);
  let worklet: AudioWorkletNode | undefined, delay: DelayNode | undefined, closed = false;
  let recording = false, warmingSince = 0, sending = false, draining = false;
  const queued: { node: AudioWorkletNode; pcm: Uint8Array<ArrayBuffer> }[] = [];
  const frames: { at: number; image: VideoFrame | HTMLCanvasElement }[] = [];
  let nativeFrames = typeof VideoFrame !== 'undefined';

  function releaseFirst() {
    const frame = frames.shift()!.image;
    if ('close' in frame) frame.close();
    else { frame.width = 1; frame.height = 1; }
  }

  function snapshot(width: number, height: number, at: number) {
    if (nativeFrames) {
      try { return new VideoFrame(video, { timestamp: Math.round(at * 1000) }); }
      catch { nativeFrames = false; }
    }
    const canvas = doc.createElement('canvas');
    canvas.width = width; canvas.height = height;
    canvas.getContext('2d', { alpha:false })!.drawImage(video,0,0,width,height);
    return canvas;
  }

  function renderFrame() {
    if (!video.videoWidth || !video.videoHeight) return;
    const at = performance.now();
    const width = video.videoWidth, height = video.videoHeight;
    if (output.width !== width) output.width = width;
    if (output.height !== height) output.height = height;
    // Retain the captured frame surfaces instead of rasterizing a full-size canvas per PCM block.
    // At 1440p, keep at most five frames when recording and three while waiting for speech.
    const interval = !recording ? 640 : width * height > 1920 * 1080 ? 320 : blockMs;
    const capacity = Math.ceil(BOT_PRESENCE_PREROLL_MS / interval) + 1;
    while (frames.length > 1 && frames[1]!.at <= at - BOT_PRESENCE_PREROLL_MS) releaseFirst();
    if (!frames.length || at - frames.at(-1)!.at >= interval - 8) {
      while (frames.length >= capacity) releaseFirst();
      frames.push({ at, image:snapshot(width,height,at) });
    }
    if (recording) {
      draw.drawImage(frames[0]!.image,0,0,output.width,output.height);
      track.requestFrame();
    }
  }
  async function send() {
    if (sending) return;
    sending = true;
    try {
      while (queued.length) {
        const { node,pcm } = queued.shift()!;
        if (worklet === node) try { await receive(pcm); } catch (error) { if (worklet === node) fail(error); }
      }
    } finally { sending = false; }
  }
  function listen(on: boolean) {
    if (closed || on === !!worklet) return;
    for (const item of source.getTracks()) item.enabled = on;
    if (!on) {
      original.disconnect(); delay?.disconnect(); delay = undefined;
      if (worklet) { worklet.port.onmessage = null; worklet.port.close(); worklet.disconnect(); worklet = undefined; }
      while (frames.length) releaseFirst();
      queued.length = 0;
      draw.clearRect(0,0,output.width,output.height);
      recording = false; track.enabled = trackAudio.enabled = false;
      return;
    }
    warmingSince = performance.now();
    delay = audio.createDelay(2); delay.delayTime.value = delaySeconds;
    original.connect(delay).connect(destination);
    const node = new AudioWorkletNode(audio,'presence-speaker-pcm',{ channelCount: 1, channelCountMode: 'explicit' });
    worklet = node;
    node.port.onmessage = event => {
      if (worklet !== node || draining) return;
      renderFrame();
      const pcm = new Uint8Array(event.data as ArrayBuffer);
      if (queued.length >= 8) queued.shift();
      queued.push({ node, pcm }); void send();
    };
    original.connect(node).connect(silence);
  }
  function close() {
    if (closed) return;
    listen(false); closed = true;
    video.pause(); video.srcObject = null;
    stream.getTracks().forEach(item => item.stop());
    original.disconnect(); silence.disconnect(); void audio.close().catch(() => undefined);
  }
  try {
    track.enabled = trackAudio.enabled = false;
    await audio.audioWorklet.addModule(pcmModule);
    await audio.resume();
    void video.play().catch(error => { if (!closed) fail(error); });
  } catch (error) { close(); throw error; }
  return { stream, listen, close, offsetMs: () => Math.min(delaySeconds * 1000, Math.max(0,performance.now() - warmingSince)),
    async drain() {
      if (!worklet || !recording || closed) return;
      // Disconnect the physical source at the user's cutoff. Let the already
      // buffered audio and matching frames reach the recorder before sealing.
      draining = true; queued.length = 0;
      for (const item of source.getTracks()) item.enabled = false;
      const end = performance.now() + delaySeconds * 1000;
      while (!closed && recording && performance.now() < end) {
        const time = performance.now() - delaySeconds * 1000;
        while (frames.length > 1 && frames[1]!.at <= time) releaseFirst();
        if (frames[0]) { draw.drawImage(frames[0].image,0,0,output.width,output.height); track.requestFrame(); }
        await new Promise(done => setTimeout(done,Math.min(80,Math.max(1,end - performance.now()))));
      }
    },
    recording(on: boolean) {
      recording = on;
      track.enabled = trackAudio.enabled = on;
      if (on) { if (frames[0]) draw.drawImage(frames[0].image,0,0,output.width,output.height); track.requestFrame(); }
    } };
}
