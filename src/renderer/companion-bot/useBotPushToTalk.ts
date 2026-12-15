import { useEffect, useEffectEvent, useState } from 'react';
import type { BotResponse, WorldlineBoxBotApi } from '../../shared/companion-bot';
import { BOT_NO_SPEECH_NOTICE_MS } from '../../shared/companion-push-to-talk';
import { localSpeechApi } from './BotVoiceInput';
import { speechBase64, VoiceRecorder } from './voice-recorder';

export interface BotPushToTalkTarget {
  start(): void;
  send(text: string, requestId: string): Promise<BotResponse>;
}

export function useBotPushToTalk(subscribe: WorldlineBoxBotApi['onPushToTalk'], scope: string,
  getTarget: () => BotPushToTalkTarget | undefined, locale: 'zh-CN' | 'en') {
  const api = localSpeechApi();
  const [capturePhase, setCapturePhase] = useState<'starting' | 'recording'>(), [pending, setPending] = useState(0);
  const [failure, setFailure] = useState<{ message: string; retry?: () => void }>();
  const pickTarget = useEffectEvent(getTarget);
  useEffect(() => {
    // Only a failed send has a transcript the user can still retry.
    if (!failure || failure.retry) return;
    const timer = setTimeout(() => setFailure(current => current === failure ? undefined : current), BOT_NO_SPEECH_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [failure]);
  useEffect(() => {
    if (!subscribe || !api) return;
    const zh = locale === 'zh-CN';
    type Recording = { recorder: VoiceRecorder; ready: boolean; cancelled: boolean; release(): void; speechId?: string };
    let active: Recording | undefined, live = true, queue = Promise.resolve();
    let latestRequestId: string;
    const outstanding = new Set<Recording>();
    const cancel = () => {
      active = undefined;
      for (const capture of outstanding) {
        capture.cancelled = true;
        capture.recorder.cancel();
        capture.release();
        if (capture.speechId) void api.request({ type: 'speech.cancel', requestId: capture.speechId }).catch(() => undefined);
      }
      if (live) setCapturePhase(undefined);
    };
    const finish = (discard: boolean) => {
      const capture = active;
      active = undefined;
      setCapturePhase(undefined);
      if (!capture) return;
      if (capture.ready && !discard) capture.recorder.stop();
      else { capture.cancelled = true; capture.recorder.cancel(); }
      capture.release();
    };
    const off = subscribe(event => {
      if (event === 'cancel') { cancel(); return; }
      if (event === 'release' || event === 'discard') { finish(event === 'discard'); return; }
      if (active) return;
      const target = pickTarget();
      if (!target) return;
      target.start();
      let release!: () => void;
      const released = new Promise<void>(resolve => { release = resolve; });
      const capture: Recording = { recorder: new VoiceRecorder(), ready: false, cancelled: false, release };
      active = capture;
      outstanding.add(capture);
      setFailure(undefined); setCapturePhase('starting'); setPending(value => value + 1);
      const recorded = capture.recorder.start(() => {}).then(result => {
        capture.ready = !!result;
        if (live && active === capture && capture.ready) setCapturePhase('recording');
        return result?.finished;
      });
      // A recorder failure can end a hold before key-up. Conversely, key-up
      // during startup must free the queue even if microphone access is pending.
      void recorded.catch(() => release());
      const requestId = crypto.randomUUID();
      latestRequestId = requestId;
      const send = async (text: string) => {
        try {
          const result = await target.send(text, requestId);
          if (!result.ok) throw Error(result.error || (zh ? '语音文字未发送。' : 'Voice text could not be sent.'));
        } catch (error) {
          if (live && !capture.cancelled) setFailure({ message: String(error instanceof Error ? error.message : error), retry: () => {
            setFailure(undefined); setPending(value => value + 1);
            queue = queue.then(async () => { if (live && !capture.cancelled) await send(text); }).finally(() => { if (live) setPending(value => value - 1); });
          } });
        }
      };
      queue = queue.then(async () => {
        try {
          await released;
          if (!live || capture.cancelled) return;
          const audio = await recorded;
          if (!live || capture.cancelled || !audio) return;
          capture.speechId = requestId;
          const result = await api.request({ type: 'speech.transcribe', requestId, audio: speechBase64(audio.wave) });
          if (!live || capture.cancelled || result.cancelled) return;
          const text = result.transcript?.text.trim();
          if (!result.ok) throw Error(result.error || (zh ? '识别失败，请重试。' : 'Recognition failed. Try again.'));
          if (!text) throw Error(zh ? '没有识别到语音，请再说一次。' : 'No speech detected. Try again.');
          await send(text);
        } catch (error) {
          if (live && !capture.cancelled && requestId === latestRequestId)
            setFailure({ message: String(error instanceof Error ? error.message : error) });
        } finally {
          outstanding.delete(capture);
          if (active === capture) { active = undefined; if (live) setCapturePhase(undefined); }
          if (live) setPending(value => value - 1);
        }
      });
    });
    return () => { live = false; off(); cancel(); setCapturePhase(undefined); setPending(0); setFailure(undefined); };
  }, [api, subscribe, scope, locale]);
  return { starting: capturePhase === 'starting', recording: capturePhase === 'recording', pending, failure, dismissFailure: () => setFailure(undefined) };
}
