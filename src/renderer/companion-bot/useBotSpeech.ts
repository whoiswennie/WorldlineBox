import { useCallback, useEffect, useRef, useState } from 'react';
import type { WorldlineBoxBotApi } from '../../shared/companion-bot';

export const speechPlaybackKey = (messageId: string, partId?: string, pageIndex?: number) =>
  pageIndex === undefined ? (partId ?? messageId) : JSON.stringify([messageId, partId, pageIndex]);

export interface SpeechProgress {
  playedMs: number;
  durationMs?: number;
  ended: boolean;
}

export function useBotSpeech(api: WorldlineBoxBotApi | undefined, report: (error: string) => void) {
  const [active, setActive] = useState<string>();
  const current = useRef<{ id: string; key: string; progress(): SpeechProgress; cancel(): void }>(undefined);
  const finished = useRef<{ key: string; progress: SpeechProgress }>(undefined);
  const progress = useCallback((key: string) => {
    if (current.current?.key === key) return current.current.progress();
    if (finished.current?.key === key) return finished.current.progress;
  }, []);
  const stop = useCallback(() => {
    current.current?.cancel();
    finished.current = undefined;
  }, []);
  useEffect(() => stop, [stop]);
  const play = useCallback((conversationId: string, messageId: string, partId?: string, level?: (value: number) => void, pageIndex?: number) => {
    const key = speechPlaybackKey(messageId, partId, pageIndex);
    if (current.current?.key === key) { stop(); return; }
    stop();
    if (!api?.speech || !api.onSpeech) return;
    let context: AudioContext;
    try { context = new AudioContext(); }
    catch { report('当前环境无法播放语音。'); return; }
    const id = crypto.randomUUID();
    const analyser = context.createAnalyser(); analyser.fftSize = 512; analyser.connect(context.destination);
    const samples = new Float32Array(analyser.fftSize);
    let nextTime = 0, remainder: number | undefined, frame = 0, count = 0, done = false;
    let duration = 0, playedBeforeGap = 0;
    // AudioContext time advances even when the network has no PCM ready.
    // Subtract queued samples and exclude all gaps between playback runs.
    const readProgress = (): SpeechProgress => ({
      playedMs: Math.max(playedBeforeGap, duration - Math.max(0, nextTime - context.currentTime)) * 1000,
      durationMs: done ? duration * 1000 : undefined,
      ended: false,
    });
    let unsubscribe = () => {};
    const close = (abort: boolean) => {
      if (current.current?.id !== id) return;
      if (!abort && duration) finished.current = { key, progress: { playedMs: duration * 1000, durationMs: duration * 1000, ended: true } };
      current.current = undefined;
      analyser.disconnect();
      unsubscribe(); cancelAnimationFrame(frame); level?.(0); setActive(undefined);
      void context.close().catch(() => undefined);
      if (abort) void api.speech?.({ type: 'stop', id }).catch(() => undefined);
    };
    const failure = (error: string) => { close(true); report(error); };
    current.current = { id, key, progress: readProgress, cancel: () => close(true) };
    setActive(key);
    const measure = () => {
      analyser.getFloatTimeDomainData(samples);
      const rms = Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
      level?.(Math.min(1, Math.max(0, (rms - .012) * 4.8)));
      frame = requestAnimationFrame(measure);
    };
    if (level) frame = requestAnimationFrame(measure);
    unsubscribe = api.onSpeech(event => {
      if (event.id !== id || current.current?.id !== id) return;
      if (event.error) { failure(event.error); return; }
      if (event.done) { done = true; if (remainder !== undefined) failure('音频数据不完整。'); else if (!count) close(false); return; }
      if (!event.audio?.length) return;
      const bytes = new Uint8Array(event.audio.length + (remainder === undefined ? 0 : 1));
      if (remainder !== undefined) bytes[0] = remainder;
      bytes.set(event.audio, bytes.length - event.audio.length);
      remainder = bytes.length % 2 ? bytes.at(-1) : undefined;
      const length = Math.floor(bytes.length / 2);
      if (!length) return;
      const buffer = context.createBuffer(1, length, 24_000), pcm = new DataView(bytes.buffer), data = buffer.getChannelData(0);
      for (let index = 0; index < length; index++) data[index] = pcm.getInt16(index * 2, true) / 32768;
      const source = context.createBufferSource(); source.buffer = buffer; source.connect(analyser);
      if (nextTime < context.currentTime) {
        playedBeforeGap = duration;
        nextTime = context.currentTime + .045;
      }
      source.start(nextTime); nextTime += buffer.duration; duration += buffer.duration; count++;
      source.onended = () => { count--; if (done && !count) close(false); };
    });
    void context.resume().then(() => current.current?.id === id ? api.speech?.({ type: 'play', id, conversationId, messageId, partId, pageIndex }) : undefined).then(result => {
      if (result && !result.ok && current.current?.id === id) failure(result.error ?? '语音播放失败。');
      if (current.current?.id !== id) void api.speech?.({ type: 'stop', id }).catch(() => undefined);
    }).catch(() => { if (current.current?.id === id) failure('语音播放失败。'); });
  }, [api, report, stop]);
  return { active, play, stop, progress };
}
