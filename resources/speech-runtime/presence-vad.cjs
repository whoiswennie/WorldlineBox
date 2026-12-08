'use strict';
// Streaming detector for one authorized speaker loopback. Keep the previous
// partial window so renderer block boundaries do not split the detector clock.
const config = JSON.parse(process.argv[2]);
const sherpa = require(config.modulePath);
const vad = new sherpa.Vad({ sileroVad: { model: config.model, threshold: 0.5, minSpeechDuration: 0.25,
  minSilenceDuration: 0.5, maxSpeechDuration: 15, windowSize: 512 }, sampleRate: 16000, numThreads: 1, provider: 'cpu', debug: 0 }, 20);
let tail = Buffer.alloc(0);
process.on('message', pcm => {
  if (!Buffer.isBuffer(pcm) || pcm.length < 1024 || pcm.length > 16384 || pcm.length % 2) process.exit(1);
  const bytes = tail.length ? Buffer.concat([tail, pcm]) : pcm;
  let detected = false, offset = 0;
  while (bytes.length - offset >= 1024) {
    const samples = new Float32Array(512);
    for (let i = 0; i < samples.length; i++) samples[i] = bytes.readInt16LE(offset + i * 2) / 32768;
    vad.acceptWaveform(samples);
    detected ||= vad.isDetected();
    while (!vad.isEmpty()) vad.pop();
    offset += 1024;
  }
  tail = Buffer.from(bytes.subarray(offset));
  if (process.connected) process.send(detected);
});
process.once('disconnect', () => process.exit(0));
