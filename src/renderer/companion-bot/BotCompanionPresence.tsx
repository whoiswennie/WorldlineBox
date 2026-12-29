import { useCallback, useContext, useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BOT_PRESENCE_RESUME_EVENT, BOT_DAILY_CLIP_SECONDS, BOT_PRESENCE_CAPTURE_EDGE, BOT_PRESENCE_CLIP_SECONDS, BOT_PRESENCE_MAX_CLIP_BYTES, type BotDesktopCaptureScope, type BotPresenceStatus, type BotPresenceMode, type WorldlineBoxBotMediaApi } from '../../shared/companion-bot-media';
import { BotIcon } from './BotIcon';
import { BotErrorNotice } from './BotErrorNotice';
import { BotMeetingPresence, BotMeetingObservations, useBotCallDocument, useBotMeetingSession } from './call-pet';
import { BotPresenceArchive } from './BotPresenceArchive';
import { createPresenceListeningStream } from './presence-listening-stream';

type Clip = ReturnType<typeof recordClip>;
type Session = { scope: BotDesktopCaptureScope; stream?: MediaStream; clip?: Clip; timer?: ReturnType<typeof setInterval>;
  listener?: Awaited<ReturnType<typeof createPresenceListeningStream>>;
  sealing?: boolean;
  uploads: Set<Promise<void>>; cycle: number; recording: boolean; startedCycle?: number; poll?(): Promise<void>; latest?: BotPresenceStatus; accept?(status: BotPresenceStatus): boolean };

function within<T>(operation: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const expired = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('陪伴采集连接超时，可重新开始陪伴。')), ms); });
  return Promise.race([operation, expired]).finally(() => clearTimeout(timer));
}

function recordClip(stream: MediaStream, seconds: number, sealed: () => void, recordingChanged: (recording: boolean) => void, offsetMs = 0) {
  const mimeType = [stream.getAudioTracks().length ? 'video/webm;codecs=vp8,opus' : 'video/webm;codecs=vp8', 'video/webm'].find(type => MediaRecorder.isTypeSupported(type));
  if (!mimeType) throw Error('当前环境无法录制陪伴短片。');
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 4_000_000, audioBitsPerSecond: 64_000 });
  const chunks: Blob[] = [];
  const startedAt = Date.now() - Math.round(offsetMs), started = performance.now();
  let bytes = 0, endedAt = startedAt;
  let reported = false;
  const report = (value: boolean) => { if (reported !== value) { reported = value; recordingChanged(value); } };
  const stop = (cutoff?: number) => {
    if (recorder.state === 'inactive') return;
    endedAt = Math.min(cutoff ?? Infinity, startedAt + Math.max(1, Math.round(performance.now() - started)));
    recorder.stop();
    report(false);
  };
  const finished = new Promise<{ bytes: Uint8Array<ArrayBuffer>; startedAt: number; endedAt: number } | undefined>((resolve, reject) => {
    recorder.ondataavailable = ({ data }) => {
      bytes += data.size;
      if (bytes > BOT_PRESENCE_MAX_CLIP_BYTES) { stop(); return; }
      if (data.size) chunks.push(data);
      if (bytes >= BOT_PRESENCE_MAX_CLIP_BYTES * .75) stop();
    };
    recorder.onstart = () => { if (recorder.state === 'recording') report(true); };
    recorder.onerror = () => { clearTimeout(timer); report(false); reject(Error('陪伴短片录制中断。')); };
    recorder.onstop = () => {
      clearTimeout(timer);
      report(false);
      if (bytes > BOT_PRESENCE_MAX_CLIP_BYTES) { reject(Error('一段陪伴录像超过本地缓存限制。')); return; }
      try { sealed(); } catch (error) { reject(error); return; }
      if (!bytes) { resolve(undefined); return; }
      void new Blob(chunks, { type: mimeType }).arrayBuffer().then(buffer => resolve({ bytes: new Uint8Array(buffer), startedAt, endedAt: Math.max(startedAt + 1, endedAt) }), reject);
    };
  });
  recorder.start(1000);
  const timer = setTimeout(stop, seconds * 1000);
  return { finished: within(finished, (seconds + 8) * 1000), stop, isRecording: () => recorder.state === 'recording' };
}

function HeartbeatCountdown({ status, zh }: { status: BotPresenceStatus; zh: boolean }) {
  const deadline = status.nextAt;
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!deadline) return;
    const refresh = () => setSeconds(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    refresh();
    const interval = setInterval(refresh, 250);
    return () => clearInterval(interval);
  }, [deadline]);
  if (status.waitingForPartner || !deadline) return null;
  const time = `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
  const label = zh ? '下次心跳' : 'Next heartbeat';
  return <time aria-label={label} title={label} className="bot-presence-countdown">{time}</time>;
}

const modes = ['daily', 'live'] as const;

// Keep the popup inside the shaped Electron window. A native select opens
// another window that can lose focus when the always-on-top pet is raised.
function PresenceModePicker({ words, value, disabled, onChange }: {
  words: Record<BotPresenceMode | 'power', string>; value: BotPresenceMode; disabled: boolean;
  onChange(value: BotPresenceMode): void;
}) {
  const id = useId();
  const [highlight, setHighlight] = useState<BotPresenceMode>();
  const open = highlight !== undefined;
  const choose = (mode: BotPresenceMode) => { setHighlight(undefined); onChange(mode); };
  return <div className="bot-presence-mode">
    <span>{words.power}</span>
    <button type="button" role="combobox" aria-label={words.power} aria-expanded={open} disabled={disabled}
      aria-controls={open ? id : undefined} aria-activedescendant={open ? id + highlight : undefined}
      onBlur={() => setHighlight(undefined)} onClick={() => setHighlight(open ? undefined : value)}
      onKeyDown={event => {
        switch (event.key) {
          case 'ArrowDown': case 'End': setHighlight('live'); break;
          case 'ArrowUp': case 'Home': setHighlight('daily'); break;
          case 'Escape': if (!open) return; setHighlight(undefined); break;
          case 'Enter': case ' ': if (!highlight) return; choose(highlight); break;
          default: return;
        }
        event.preventDefault(); event.stopPropagation();
      }}>
      {words[value]}<BotIcon name="chevron-down" />
    </button>
    {open && <div id={id} role="listbox" aria-label={words.power}>
      {modes.map(mode => <button type="button" key={mode} role="option" id={id + mode} tabIndex={-1}
        aria-selected={value === mode} data-highlighted={highlight === mode || undefined}
        onPointerDown={event => event.preventDefault()} onPointerMove={() => setHighlight(mode)}
        onClick={() => choose(mode)}>{words[mode]}{value === mode && <BotIcon name="check" />}</button>)}
    </div>}
  </div>;
}

function presenceActivity(status: BotPresenceStatus, recording: boolean, pausedForChat: boolean, zh: boolean, petName?: string) {
  const capture = recording ? 'recording' : status.screenshot;
  const activity = status.phase ?? (status.capturePaused ? 'paused' : status.capture === 'screen' ? 'waiting' : 'starting');
  const labels = zh ? { recording: '正在录屏', capturing: '正在截图', 'just-captured': '刚刚已截图', sealing: '正在收尾采集',
    preparing: '正在整理画面与字幕', observing: status.vision ? '正在观察本轮画面' : '正在理解本轮记录', paused: '采集暂缓', waiting: '等待下次截图', starting: '准备录屏' }
    : { recording: 'Recording screen', capturing: 'Taking screenshot', 'just-captured': 'Screenshot taken', sealing: 'Finishing capture',
      preparing: 'Preparing frames and subtitles', observing: status.vision ? 'Reviewing captured frames' : 'Reviewing this round', paused: 'Capture on hold', waiting: 'Waiting for screenshot', starting: 'Preparing to record' };
  const petLabels = !petName ? labels : zh ? { recording: petName + '正在录下这段画面', capturing: '让我截一张，记住这一刻',
    'just-captured': '截好啦，刚才的画面我留住了', sealing: '这段看完啦，我收个尾', preparing: '我在整理刚才看到的画面',
    observing: '我在回想刚才那一幕', paused: '让我先歇会儿，这会儿没看屏幕', waiting: '我在旁边陪你，这会儿没看屏幕', starting: '等我准备好，再陪你看屏幕' }
    : { recording: petName + ' is recording this part', capturing: petName + ' is taking a look at your screen',
      'just-captured': petName + ' saw that moment', sealing: 'Taking one last look', preparing: 'Recalling the last few moments',
      observing: petName + ' is reflecting', paused: 'Taking a short break', waiting: petName + ' is keeping you company', starting: petName + ' is looking at your screen' };
  if (!recording && capture !== 'capturing') {
    if (pausedForChat) return { id: 'chat', capture: 'idle', icon: 'quote' as const,
      text: petName ? (zh ? petName + '正专心和你聊天，先不看屏幕' : petName + ' is chatting with you, screen capture paused')
        : (zh ? '观察暂停 · 等待交流结束' : 'Observation paused during conversation') };
    if (status.returnedAt !== undefined) return { id: 'welcome', capture: 'idle', icon: 'sparkles' as const, text: zh ? '欢迎回来。' : 'Welcome back.' };
  }
  const id = capture ?? activity;
  const icons = { recording: 'video', capturing: 'screen', 'just-captured': 'image', sealing: 'clock',
    preparing: 'journal', observing: 'image', paused: 'pause', waiting: 'clock', starting: 'screen' } as const;
  return { id, icon: icons[id], text: petLabels[id], capture: recording ? 'recording' : capture === 'capturing' ? 'screenshot' : 'idle' };
}

export function BotCompanionPresence({ api, conversationId, surface, petName, meeting, zh, controlsTarget, statusTarget, onStarted, interacting }: {
  api: WorldlineBoxBotMediaApi; conversationId: string; surface: 'chat' | 'pet'; zh: boolean;
  meeting: boolean; controlsTarget: HTMLElement | null; statusTarget: HTMLElement | null; onStarted(): void; interacting?: boolean; petName?: string;
}) {
  const doc = useBotCallDocument();
  const sessionId = useBotMeetingSession();
  const remembered = useContext(BotMeetingPresence);
  const openObservations = useContext(BotMeetingObservations);
  const active = useRef<Session>(undefined);
  const [recording, setRecording] = useState(false);
  const inConversation = useRef(interacting);
  useEffect(() => {
    inConversation.current = interacting;
    const session = active.current;
    if (interacting && session) {
      session.recording = false;
      session.clip?.stop();
      session.listener?.listen(false);
      for (const track of session.stream?.getTracks() ?? []) track.enabled = false;
    }
    void session?.poll?.();
  }, [interacting]);
  const [mode, setMode] = useState<'off' | 'starting' | 'active' | 'paused'>('off');
  const [energy, setEnergy] = useState<BotPresenceMode>(remembered?.energy ?? 'daily');
  const [changing, setChanging] = useState(false);
  const [archiveScope, setArchiveScope] = useState<BotDesktopCaptureScope>();
  const [status, setStatus] = useState<BotPresenceStatus>();
  const [error, setError] = useState('');
  const [speakerNotice,setSpeakerNotice] = useState('');
  useEffect(() => api.onPresenceActivity?.(event => {
    const session = active.current;
    if (session && event.requestId === session.scope.requestId && event.conversationId === conversationId
      && event.surface === surface && event.status.cycle >= session.cycle) session.accept?.(event.status);
  }), [api, conversationId, surface]);
  const switchId = useRef(0);
  const closing = useRef<Promise<void>>(undefined);
  const release = useCallback((seal = false) => {
    const session = active.current;
    if (!session) return closing.current;
    active.current = undefined;
    session.sealing = seal && !inConversation.current && !session.latest?.capturePaused;
    clearInterval(session.timer);
    session.recording = false;
    const cutoff = Date.now();
    const tail = session.sealing && session.clip && session.listener ? session.listener.drain() : undefined;
    if (!tail) { session.clip?.stop(cutoff); session.listener?.close(); }
    session.stream?.getTracks().forEach(track => track.stop());
    const finish = (async () => {
      try {
        if (session.sealing && session.uploads.size) {
          // Fence main-process screenshots, chat observation and the heartbeat
          // immediately. Only the already sealed renderer bytes may follow.
          const fenced = api.request({ type:'desktop.presence.seal',...session.scope });
          const finishTail = tail?.finally(() => { session.clip?.stop(cutoff); session.listener?.close(); });
          await Promise.all([fenced, finishTail, ...session.uploads]);
        }
      } finally {
        session.sealing = false;
        await api.request({ type: 'desktop.cancel', ...session.scope }).catch(() => undefined);
      }
    })();
    closing.current = finish;
    void finish.finally(() => { if (closing.current === finish) closing.current = undefined; }).catch(() => undefined);
    return finish;
  }, [api]);
  useEffect(() => () => { switchId.current++; void release(); }, [release, conversationId, surface, doc]);

  const forget = () => {
    remembered?.setEnergy(undefined);
    if (sessionId) void api.request({ type: 'desktop.presence.forget', conversationId, surface, sessionId, requestId: crypto.randomUUID() })
      .then(result => { if (!result.ok) setError(result.error || (zh ? '无法更新陪伴状态。' : 'Could not update companion mode.')); }).catch(reason => setError(String(reason)));
  };
  const stop = (paused: boolean, seal = true) => {
    switchId.current++;
    void release(seal)?.catch(reason => setError(reason instanceof Error ? reason.message : String(reason)));
    setRecording(false); setStatus(undefined); setError(''); setChanging(false); setMode(paused ? 'paused' : 'off');
  };
  const endPresence = (paused: boolean) => { forget(); stop(paused); };
  const start = async (selection = energy, restoring = false, switching = false) => {
    if (active.current) return;
    const scope = { conversationId, surface, requestId: crypto.randomUUID() };
    const daily = selection === 'daily';
    const session: Session = { scope, uploads: new Set(), cycle: 0, recording: false };
    const current = () => active.current === session;
    active.current = session;
    setError(''); setSpeakerNotice(''); setStatus(undefined); setMode('starting');
    if (!switching) onStarted();
    const fail = (reason: unknown) => {
      if (current()) { stop(false,false); setError(reason instanceof Error ? reason.message : String(reason)); }
    };
    try {
      if (!sessionId) throw Error(zh ? '请先打开悬浮球或桌宠。' : 'Open a floating avatar or desktop pet first.');
      await closing.current;
      if (!current()) return;
      const ready = await within(api.request({ type: 'desktop.presence.start', ...scope, sessionId, energy: selection, meeting, interacting: inConversation.current }), 15_000);
      if (!current()) {
        void api.request({ type: 'desktop.cancel', ...scope }).catch(() => undefined);
        return;
      }
      if (!ready.ok) throw Error(ready.error);
      session.cycle = ready.presence?.cycle ?? 0;
      setStatus(ready.presence);
      const connect = async () => {
        const devices = doc.defaultView?.navigator.mediaDevices;
        if (!devices?.getDisplayMedia) throw Error(zh ? '当前窗口无法采集桌面。' : 'Desktop capture is unavailable in this window.');
        const size = ready.presenceVideoSize;
        const width = size?.width ?? BOT_PRESENCE_CAPTURE_EDGE, height = size?.height ?? BOT_PRESENCE_CAPTURE_EDGE;
        const video = { frameRate: { ideal: 6, max: 8 }, width: { ideal: width, max: width }, height: { ideal: height, max: height } };
        let stream: MediaStream;
        try { stream = await devices.getDisplayMedia({ video, audio:true }); }
        catch (reason) {
          if (!current() || !['NotSupportedError','NotFoundError','NotReadableError'].includes((reason as Error)?.name)) throw reason;
          const fallback = await api.request({ type:'desktop.presence.visual-fallback', ...scope });
          if (!fallback.ok || !current()) throw reason;
          stream = await devices.getDisplayMedia({ video, audio:false });
        }
        if (!current()) { stream.getTracks().forEach(track => track.stop()); return; }
        session.stream = stream;
        for (const track of stream.getTracks()) track.enabled = false;
        for (const track of stream.getVideoTracks()) track.contentHint = 'detail';
        if (!stream.getVideoTracks().length) throw Error(zh ? '未取得桌面画面。' : 'Screen capture is unavailable.');
        for (const track of stream.getVideoTracks()) track.addEventListener('ended', () => fail(Error(zh ? '屏幕共享已结束。' : 'Desktop sharing has ended.')), { once: true });
        if (stream.getAudioTracks().length) {
          try {
            const listener = await createPresenceListeningStream(doc, stream, async pcm => {
              if (!current() || inConversation.current) return;
              try {
                const reply = await within(api.request({ type:'desktop.presence.audio-sample', ...scope, pcm }), 15_000);
                if (!reply.ok) throw Error(reply.error || (zh ? '电脑人声检测暂不可用。' : 'System speech detection is unavailable.'));
                if (current()) setSpeakerNotice('');
              } catch (reason) { if (current()) setSpeakerNotice(reason instanceof Error ? reason.message : String(reason)); }
            }, fail);
            if (!current()) { listener.close(); return; }
            session.listener = listener;
          } catch {
            if (current()) setSpeakerNotice(zh ? '当前无法检测电脑人声，会继续按画面录制。' : 'Speech detection is unavailable. Visual capture will continue.');
          }
        } else setSpeakerNotice(zh ? '当前共享没有电脑音轨，只会按画面录制。' : 'No system audio track is shared. Visual capture is available.');
      };
      if (restoring) {
        const view = doc.defaultView;
        if (!view) throw Error('陪伴窗口已关闭。');
        const listener = new AbortController();
        const connected = new Promise<void>((resolve, reject) => {
          view.addEventListener(BOT_PRESENCE_RESUME_EVENT, event => {
            if ((event as CustomEvent).detail !== scope.requestId) return;
            listener.abort();
            if (current()) void connect().then(resolve, reject);
            else resolve();
          }, { signal: listener.signal });
        });
        try {
          await within(Promise.all([connected, api.request({ type: 'desktop.presence.resume', ...scope, sessionId })
            .then(result => { if (!result.ok) throw Error(result.error); })]), 15_000);
        } finally { listener.abort(); }
      } else await within(connect(), 15_000);
      if (!current()) return;
      const saved = await api.request({ type: 'desktop.presence.remember', ...scope, sessionId });
      if (!current()) return;
      if (!saved.ok) throw Error(saved.error);
      remembered?.setEnergy(selection);
      setMode('active');
      const recordNext = () => {
        if (!current() || !session.recording || !session.stream || session.clip || session.uploads.size >= 2) return;
        const cycle = session.cycle;
        if (daily && session.startedCycle === cycle) return;
        if (daily) session.startedCycle = cycle;
        if (session.listener) session.listener.recording(true);
        else for (const track of session.stream.getTracks()) track.enabled = true;
        const clip = recordClip(session.listener?.stream ?? session.stream, session.latest?.clipSeconds ?? (daily ? BOT_DAILY_CLIP_SECONDS : BOT_PRESENCE_CLIP_SECONDS), () => {
          if (session.clip === clip) session.clip = undefined;
          if (session.listener) session.listener.recording(false);
          else for (const track of session.stream?.getTracks() ?? []) track.enabled = false;
          recordNext();
        }, value => {
          if (!current()) return;
          if (value) session.startedCycle = cycle;
          setRecording(value);
          void api.request({ type: 'desktop.presence.recording', ...scope, cycle, recording: value }).catch(() => undefined);
        }, session.listener?.offsetMs());
        session.clip = clip;
        const upload = clip.finished.then(async data => {
          if (data && (current() || session.sealing) && !inConversation.current) {
            const saved = await within(api.request({ type: 'desktop.presence.clip', ...scope, ...data, cycle }), 10_000);
            if (!saved.ok) throw Error(saved.error);
          }
        });
        session.uploads.add(upload);
        void upload.catch(fail).finally(() => { session.uploads.delete(upload); if (current() && session.recording) { try { recordNext(); } catch (reason) { fail(reason); } } });
      };
      const updateRecorder = (status: BotPresenceStatus) => {
        const listen = !status.capturePaused && !status.waitingForPartner && !inConversation.current;
        const record = listen && status.capture === 'video' && (!status.thinking || status.recordDuringReview === true);
        session.recording = record;
        if (!record) session.clip?.stop();
        session.listener?.listen(listen);
        if (record) recordNext();
      };
      session.accept = status => {
        if (status.cycle < session.cycle || (status.revision ?? 0) < (session.latest?.revision ?? 0)) return false;
        session.latest = status;
        session.cycle = status.cycle;
        setStatus(status);
        updateRecorder(status);
        return true;
      };
      let polling = false;
      let flushedCycle: number | undefined;
      const poll = async () => {
        if (!current() || polling) return;
        polling = true;
        try {
          const result = await within(api.request({ type: 'desktop.presence.status', ...scope, recordingCycle: session.startedCycle,
            recording: session.clip?.isRecording() ?? false, interacting: inConversation.current }), 10_000);
          if (!current()) return;
          if (!result.ok || !result.presence) throw Error(result.error || (zh ? '陪伴模式已结束。' : 'Companion mode has ended.'));
          if (!session.accept!(result.presence)) return;
          const { flushCycle } = result.presence;
          if (flushCycle !== undefined && flushCycle !== flushedCycle) {
            await Promise.all([...session.uploads]);
            if (!current()) return;
            const ack = await within(api.request({ type: 'desktop.presence.flushed', ...scope, cycle: flushCycle }), 10_000);
            if (!ack.ok) throw Error(ack.error);
            flushedCycle = flushCycle;
          }
        } catch (reason) { fail(reason); } finally { polling = false; }
      };
      if (ready.presence) session.accept(ready.presence);
      session.poll = poll;
      session.timer = setInterval(() => { void poll(); }, daily ? 2000 : 750);
      void poll();
    } catch (reason) { fail(reason); }
  };
  const resume = useEffectEvent(() => {
    if (!remembered?.energy || active.current) return;
    setEnergy(remembered.energy);
    void start(remembered.energy, true);
  });
  useEffect(() => {
    if (!meeting || !sessionId) return;
    const timer = setTimeout(() => resume(), 0);
    return () => clearTimeout(timer);
  }, [api, sessionId, doc, meeting, surface, conversationId]);

  const changeMode = async (value: BotPresenceMode) => {
    if (value === energy || changing) return;
    const id = ++switchId.current;
    setEnergy(value);
    if (!active.current) return;
    setChanging(true);
    setRecording(false);
    setStatus(undefined);
    setMode('starting');
    try {
      await release(true);
      if (switchId.current === id) await start(value, false, true);
    } catch (reason) {
      if (switchId.current === id) { setError(reason instanceof Error ? reason.message : String(reason)); setMode('off'); }
    } finally {
      if (switchId.current === id) setChanging(false);
    }
  };
  const interrupt = async () => {
    const session = active.current;
    if (!session) return;
    try {
      const result = await api.request({ type: 'desktop.presence.interrupt', ...session.scope });
      if (!result.ok) throw Error(result.error);
      if (active.current === session) setStatus(result.presence);
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  };

  const words = zh ? { power: '陪伴方式', daily: '朝夕相伴', live: '此刻同频', start: '开始陪伴', resume: '继续陪伴', pause: '暂停陪伴', stop: '结束陪伴' }
    : { power: 'Companion mode', daily: 'Daily company', live: 'In the moment', start: 'Start companion mode', resume: 'Resume companion mode', pause: 'Pause companion mode', stop: 'End companion mode' };
  const label = mode === 'paused' ? (zh ? '陪伴已暂停' : 'Companion mode paused') : mode === 'starting' ? (zh ? '正在连接桌面' : 'Connecting to the desktop')
    : status?.vision === false ? (zh ? '陪伴中 · 模型无图像能力' : 'Alongside you · model has no vision') : zh ? '陪伴中' : 'Alongside you';
  const diagnostic = error || status?.error;
  const dailyPet = surface === 'pet' && energy === 'daily';
  const expand = surface === 'pet' && mode !== 'off' ? remembered?.showControls : undefined;
  const iconOnly = dailyPet || !!expand;
  const hint = mode === 'active' ? `${label} · ${words[energy]}` : label;
  const activity = mode === 'active' && status
    ? presenceActivity(status, recording, !!(interacting || status.waitingForPartner), zh, dailyPet ? undefined : petName)
    : { id: mode, capture: 'idle', icon: mode === 'paused' ? 'pause' as const : 'screen' as const, text: label };
  const indicator = <span className="bot-presence-activity" role="status" aria-atomic="true" data-capture={activity.capture}
    data-activity={iconOnly ? activity.id : undefined} aria-label={iconOnly ? activity.text : undefined}
    title={expand ? undefined : iconOnly ? activity.text : hint}>
    <BotIcon name={iconOnly && activity.id === 'chat' ? 'chat' : activity.icon} />
    {!iconOnly && <small data-activity={activity.id}>{activity.text}</small>}
  </span>;
  const expandLabel = diagnostic ? (zh ? '查看陪伴异常' : 'View companion error') : (zh ? '展开陪伴控制' : 'Show companion controls');
  const last = status?.last;
  const outcomes = zh ? { responded: '上轮已回应', observed: '上轮已观察', failed: '上轮未完成', interrupted: '上轮已中断' }
    : { responded: 'Last round replied', observed: 'Last round observed', failed: 'Last round did not finish', interrupted: 'Last round interrupted' };
  const lastLabel = last && outcomes[last.outcome];
  const settingsLabel = zh ? '陪伴设置' : 'Companion settings';
  const powerLabel = mode === 'off' ? words.start : mode === 'paused' ? words.resume : words.stop;
  const busy = mode === 'starting' || changing;
  return <>
    {remembered?.shortcuts && createPortal(<>
      <button type="button" className="bot-pet-settings" title={settingsLabel} aria-label={settingsLabel}
        onClick={remembered.showControls}><BotIcon name="settings" /></button>
      <button type="button" className="bot-pet-power" title={powerLabel + ' · ' + words[energy]} aria-label={powerLabel}
        disabled={busy} aria-pressed={mode === 'active'} onClick={() => mode === 'active' ? endPresence(false) : void start()}>
        <BotIcon name="power" /></button>
    </>, remembered.shortcuts)}
    {controlsTarget && createPortal(<div className="bot-presence-settings">
      <PresenceModePicker words={words} value={energy} disabled={busy} onChange={value => void changeMode(value)} />
      <small>{energy === 'daily'
        ? (zh ? '留意画面变化，听到电脑播放人声时录一段，分次整理成日记。' : 'Notice screen changes, record clips when speech plays on your computer, and write a diary.')
        : (zh ? '一起看眼前的画面，电脑播放人声时会录屏，字幕可在心跳事件线查看。' : 'Watch together. Speech from the computer triggers recording, with transcripts in the heartbeat timeline.')}</small>
      {(mode === 'off' || mode === 'paused') && <>
        <small>{zh ? '开着陪伴退出软件，下次启动会自动继续。' : 'Quitting with companion mode on resumes it at the next launch.'}</small>
        <button type="button" onClick={() => void start()}>{mode === 'paused' ? words.resume : words.start}</button>
      </>}
      {mode === 'off' && remembered?.energy && <button type="button" onClick={() => endPresence(false)}>{words.stop}</button>}
      {mode === 'active' && status?.vision === false && <small>{label}</small>}
      {mode === 'active' && speakerNotice && <small role="status">{speakerNotice}</small>}
      {expand && diagnostic && <div role="alert"><BotErrorNotice message={diagnostic} zh={zh} /></div>}
      {expand && !busy && <div className="bot-presence-actions">
        {mode === 'active' && status?.thinking && <button type="button" onClick={() => void interrupt()}>{zh ? '中断本轮' : 'Interrupt this round'}</button>}
        {mode === 'active' && <button type="button" onClick={() => endPresence(true)}>{words.pause}</button>}
        <button type="button" onClick={() => endPresence(false)}>{words.stop}</button>
      </div>}
      {mode === 'active' && status?.daily && <small>
        {zh ? `今日已出稿 ${status.daily.organized} 批 · 未出稿 ${status.daily.pending} 批` : `Today · ${status.daily.organized} drafted · ${status.daily.pending} undrafted`}
      </small>}
      {mode === 'active' && status && !status.daily && !interacting && !status.waitingForPartner && <>
        {last && lastLabel && <small title={new Date(last.at).toLocaleTimeString(zh ? 'zh-CN' : 'en-US')}>{lastLabel}</small>}
        {status.nextAt && <small>{zh ? '下次心跳 ' : 'Next heartbeat '}<HeartbeatCountdown status={status} zh={zh} /></small>}
      </>}
      {energy === 'daily' && openObservations && <button type="button" className="is-quiet" onClick={() => { onStarted(); openObservations(); }}>
        {zh ? '观察记录' : 'Observation records'}</button>}
      {energy === 'live' && <button className="is-quiet" type="button" onClick={() => {
        setArchiveScope({ conversationId, surface, requestId: crypto.randomUUID() });
        onStarted();
      }}>{zh ? '查看心跳事件线' : 'View heartbeat timeline'}</button>}
    </div>, controlsTarget)}
    {archiveScope && <BotPresenceArchive api={api} scope={archiveScope} zh={zh} onClose={() => setArchiveScope(undefined)} />}
    {statusTarget && !expand && createPortal(diagnostic && <div className="bot-presence-error-row">
      <div className="bot-presence-error">
        <div role="alert"><BotErrorNotice message={diagnostic} zh={zh} /></div>
        {mode === 'off' && <button className="bot-presence-error-close" type="button"
          aria-label={zh ? '关闭错误提示' : 'Dismiss error'} onClick={() => setError('')}><BotIcon name="close" /></button>}
      </div>
    </div>, statusTarget)}
    {statusTarget && mode !== 'off' && createPortal(<div className={`bot-presence-status${dailyPet ? ' is-daily' : ''}${iconOnly ? ' is-icon' : ''}`} data-mode={mode}>
      {expand ? <button type="button" className="bot-presence-badge" aria-label={expandLabel} title={`${activity.text} · ${expandLabel}`}
        data-error={!!diagnostic || undefined} onClick={expand}>{indicator}</button> : <>
        {indicator}
        {mode === 'active' && <>
          {status?.thinking && <button type="button" title={zh ? '中断本轮' : 'Interrupt this round'} aria-label={zh ? '中断本轮' : 'Interrupt this round'} onClick={() => void interrupt()}><BotIcon name="stop" /></button>}
          <button type="button" title={words.pause} aria-label={words.pause} onClick={() => endPresence(true)}><BotIcon name="pause" /></button>
        </>}
        {mode === 'paused' && <button type="button" title={words.resume} aria-label={words.resume} onClick={() => void start()}><BotIcon name="play" /></button>}
        <button type="button" title={words.stop} aria-label={words.stop} onClick={() => endPresence(false)}><BotIcon name="close" /></button>
      </>}
    </div>, statusTarget)}
  </>;
}
