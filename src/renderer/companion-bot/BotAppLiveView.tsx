import { useEffect, useRef, useState, type RefObject } from 'react';
import type { BrowserState, WorldlineBoxBrowserApi } from '../../shared/browser';
import type { WorldlineBoxBotApi } from '../../shared/companion-bot';
import { NETEASE_HOME } from '../../shared/music';
import { useChatMusicControl } from '../music/MusicProvider';
import { playerTime } from './app-workbench-labels';
import { BotIcon } from './BotIcon';

export function useVisibleCard(ref: RefObject<HTMLElement | null>, active: boolean) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!active || !node) return;
    const doc = node.ownerDocument;
    let inView = typeof IntersectionObserver === 'undefined';
    const update = () => setVisible(inView && !doc.hidden);
    const observer = typeof IntersectionObserver !== 'undefined' && new IntersectionObserver(entries => {
      inView = !!entries[0]?.isIntersecting; update();
    });
    if (observer) observer.observe(node);
    doc.addEventListener('visibilitychange', update);
    update();
    return () => { if (observer) observer.disconnect(); doc.removeEventListener('visibilitychange', update); };
  }, [active, ref]);
  return active && visible;
}

export function AppFrame({ api, conversationId, messageId, stepId, large, live, zh, companionId, tabId, idle }: {
  companionId?:string; tabId?:string; idle?:boolean;
  api: WorldlineBoxBotApi; conversationId: string; messageId: string; stepId: string; large: boolean; live: boolean; zh: boolean;
}) {
  const [frame, setFrame] = useState<string>();
  const [current, setCurrent] = useState(false);
  useEffect(() => {
    if (!live) return;
    let disposed = false, timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      const response = await api.request(companionId && tabId ? {type:'computer.preview',conversationId,companionId,tabId}
        : { type: 'app.frame', conversationId, messageId, stepId, large }).catch(() => undefined);
      if (disposed) return;
      setCurrent(!!response?.appFrame);
      if (companionId || response?.appFrame) setFrame(response?.appFrame);
      if (response?.ok) timer = setTimeout(read, idle ? 1200 : large ? 360 : 650);
    };
    void read();
    return () => { disposed = true; clearTimeout(timer); };
  }, [api, conversationId, messageId, stepId, large, live, companionId, tabId, idle]);
  if (!frame) return null;
  return <figure className="bot-app-frame">
    <img alt={zh ? '应用画面' : 'App preview'} src={frame} />
    <figcaption>{live && current ? zh ? '实时画面' : 'Live' : zh ? '最近画面' : 'Last frame'}</figcaption>
  </figure>;
}

export function TabControls({ api, tabId, open, zh }: {
  api?: WorldlineBoxBrowserApi; tabId: string; open?(id: string): void; zh: boolean;
}) {
  const [state, setState] = useState<BrowserState>(), [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!api) return;
    let current = true;
    const update = (next: BrowserState) => {
      if (current) setState(previous => previous && previous.revision > next.revision ? previous : next);
    };
    const off = api.onChanged(update);
    void api.request({ type: 'state' }).then(result => { if (result.ok && result.state) update(result.state); }).catch(() => undefined);
    return () => { current = false; off(); };
  }, [api]);
  const paused = state?.companions?.pausedTabIds.includes(tabId), all = state?.companions?.paused;
  const tab = state?.tabs.find(tab => tab.id === tabId);
  const toggle = async () => {
    if (!api || busy) return;
    setBusy(true); setError('');
    try {
      const response = await api.request({ type: 'companion.pause', tabId, paused: !paused });
      if (!response.ok) throw Error(response.error);
      if (response.state) setState(response.state);
    } catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  };
  if (state && !tab) return <p>{zh ? '此标签页已关闭' : 'Tab closed'}</p>;
  return <div className="bot-app-tab-tools">
    {open && <button type="button" onClick={() => open(tabId)}><BotIcon name="workbench" />{zh ? '打开当前标签页' : 'Open tab'}</button>}
    {api && <button type="button" disabled={!tab || all || busy} onClick={() => void toggle()}>
      <BotIcon name={paused ? 'play' : 'pause'} />
      {all ? zh ? '所有标签页已暂停' : 'All tabs paused' : paused ? zh ? '恢复伙伴操作' : 'Allow companion' : zh ? '暂停伙伴操作此页' : 'Pause companion on this tab'}
    </button>}
    {error && <small role="alert">{error}</small>}
  </div>;
}

export function LiveMusicControl({ room, global, zh, open }: {
  room: string; global: boolean; zh: boolean; open(url: string): void;
}) {
  const control = useChatMusicControl(), target = global ? 'global' : 'inline';
  const [state, setState] = useState<Record<string, unknown>>({});
  const [error, setError] = useState('');
  const lifetime = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    if (!control) return;
    const controller = new AbortController();
    lifetime.current = controller;
    let timer: ReturnType<typeof setTimeout>;
    const update = async () => {
      const status = await control(room, { action: 'status', target }, controller.signal).catch(() => undefined);
      if (controller.signal.aborted) return;
      if (status) setState(status);
      timer = setTimeout(update, 1000);
    };
    void update();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [room, control, target]);
  const act = async (action: 'previous' | 'next' | 'pause' | 'resume') => {
    if (!control || !lifetime.current) return;
    setError('');
    try { await control(room, { action, target }, lifetime.current.signal); }
    catch (cause) { if (!lifetime.current.signal.aborted) setError(String(cause)); }
  };
  const name = typeof state.trackName === 'string' ? state.trackName : '';
  const id = typeof state.trackId === 'string' && /^[1-9]\d{0,19}$/.test(state.trackId) ? state.trackId : '';
  if (!control || !name && !id) return null;
  const playing = !!state.playing;
  const position = Number(state.positionSeconds) || 0, duration = Number(state.durationSeconds) || 0;
  return <div className="bot-app-now-playing">
    <div><small>{global ? zh ? '全局播放器' : 'Global player' : zh ? '对话播放器' : 'Chat player'}</small>
      <strong>{name || id}</strong><progress max={duration || 1} value={position} />
      <small>{state.loading ? zh ? '加载中' : 'Loading' : playerTime(position) + ' / ' + playerTime(duration)}</small></div>
    <button type="button" aria-label={zh ? '上一首' : 'Previous'} onClick={() => void act('previous')}><BotIcon name="skip-back" /></button>
    <button type="button" aria-label={playing ? zh ? '暂停' : 'Pause' : zh ? '继续播放' : 'Resume'} onClick={() => void act(playing ? 'pause' : 'resume')}><BotIcon name={playing ? 'pause' : 'play'} /></button>
    <button type="button" aria-label={zh ? '下一首' : 'Next'} onClick={() => void act('next')}><BotIcon name="skip-forward" /></button>
    {id && <button type="button" title={zh ? '在网易云打开' : 'Open on NetEase'} onClick={() => open(NETEASE_HOME + '/#/song?id=' + id)}><BotIcon name="workbench" /></button>}
    {(error || typeof state.error === 'string' && state.error) && <small role="alert">{error || String(state.error)}</small>}
  </div>;
}
