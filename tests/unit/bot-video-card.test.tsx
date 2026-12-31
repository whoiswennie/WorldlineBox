// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { BotEvent, WorldlineBoxBotApi } from '../../src/shared/companion-bot';
import type { WorldlineBoxBrowserApi } from '../../src/shared/browser';
import { BotVideoCard, useVideoSurface } from '../../src/renderer/companion-bot/BotVideoCard';
import { BotPlatformAccounts } from '../../src/renderer/companion-bot/BotPlatformAccounts';

Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT:true});
it('plays a live publication once and keeps remounted, restored and background cards silent', () => {
  let send: ((event:BotEvent)=>void) | undefined;
  const api = {onEvent(listener: typeof send) {send=listener; return () => {send=undefined;};}} as WorldlineBoxBotApi;
  function Transcript({show,enabled,room='room',autoPlay=true}:{show:boolean;enabled:boolean;room?:string;autoPlay?:boolean}) {
    const playback = useVideoSurface(api,room,'chat',enabled,undefined,autoPlay);
    return show && <BotVideoCard card={{id:'card',videoId:'BV1B7411m7LV',page:1,title:'作品'}} zh playback={playback} openUrl={()=>undefined} />;
  }
  const host = document.createElement('div'), root = createRoot(host);
  const render = (show:boolean,enabled=true,autoPlay=true,room='room') => act(() => root.render(<Transcript show={show} enabled={enabled} autoPlay={autoPlay} room={room} />));
  const present = () => act(() => send?.({type:'video-present',cardId:'card',surface:'chat',conversationId:'room'}));
  try {
    render(true);
    expect(host.querySelector('webview')).toBeNull();
    render(false); present(); render(true);
    expect(host.querySelector('webview')?.getAttribute('partition')).toBe('persist:worldlinebox-browser');
    render(false); render(true);
    expect(host.querySelector('webview')).toBeNull();
    act(() => host.querySelector('button')!.click());
    expect(host.querySelector('webview')).toBeTruthy();
    render(true,true,false);
    expect(host.querySelector('webview')).toBeTruthy();
    render(true,true,true);
    expect(host.querySelector('webview')).toBeTruthy();
    render(true,true,true,'other-room');
    expect(host.querySelector('webview')).toBeNull();
    render(true,false); present(); render(true);
    expect(host.querySelector('webview')).toBeNull();
  } finally { act(() => root.unmount()); }
});

it('checks both platform accounts and opens only the explicitly chosen sign-in page', async () => {
  const host = document.createElement('div'), root = createRoot(host);
  document.body.append(host);
  const open = vi.fn(), request = vi.fn<WorldlineBoxBrowserApi['request']>(async input => input.type === 'platform.status'
    ? { ok: true, account: input.platform === 'music' ? 'session' : 'guest' } : { ok: true, accountTabId: 'official' });
  try {
    await act(async () => root.render(<BotPlatformAccounts api={{ request } as unknown as WorldlineBoxBrowserApi} zh back={vi.fn()} open={open} />));
    expect(host.textContent).toContain('本机有登录记录');
    expect(request).toHaveBeenCalledTimes(2);
    expect(open).not.toHaveBeenCalled();
    await act(() => host.querySelector<HTMLButtonElement>('[aria-label="登录 · 哔哩哔哩"]')!.click());
    expect(request).toHaveBeenLastCalledWith({ type: 'platform.open', platform: 'video', manage: false });
    expect(open).toHaveBeenCalledWith('official');
  } finally { act(() => root.unmount()); host.remove(); }
});
