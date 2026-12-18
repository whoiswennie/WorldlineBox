import { useEffect, useRef, useState } from 'react';
import type { BotCompanion, WorldlineBoxBotApi } from '../../shared/companion-bot';
import { BotSourceTag, companionName } from './BotCompanionSource';
import { botAssetUrl, companionPortrait } from './BotAvatar';
import { builtinBotCompanion } from '../../shared/builtin-bot-companions';
import './bot-portrait.css';
import { centeredPortrait, portraitRect, type PortraitCrop } from '../../shared/companion-portrait';
import { portraitFromFile } from './portrait-file';
import { BotIcon } from './BotIcon';

export function PortraitActions({ zh, busy, hasAvatar, onPick, onRemove }: {
  zh: boolean; busy: boolean; hasAvatar: boolean; onPick(file: File): void; onRemove(): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const label = zh ? '更换头像' : 'Change portrait';
  return <div className="bot-portrait-actions" aria-busy={busy}>
    <input hidden ref={input} type="file" aria-label={label} accept="image/png,image/jpeg,image/webp" disabled={busy}
      onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) onPick(file);
      }} />
    <button type="button" disabled={busy} onClick={() => input.current?.click()}><BotIcon name="image" />{label}</button>
    {hasAvatar && <button type="button" disabled={busy} onClick={onRemove}>{zh ? '卸下头像' : 'Remove portrait'}</button>}
  </div>;
}

const sameCrop = (a:PortraitCrop, b:PortraitCrop) => a.x === b.x && a.y === b.y && a.zoom === b.zoom;
const clamp = (value:number) => Math.max(0, Math.min(1,value));
type Portrait = { url:string; crop:PortraitCrop; revision:string; mode:'current'|'replace'|'restore' };

export function BotPortraitDialog({ api, companion, zh, changed, close }: {
  api:WorldlineBoxBotApi; companion:BotCompanion; zh:boolean; changed?():void; close():void;
}) {
  const companionId = companion.id, linked = !!companion.linked;
  const label = zh ? '头像' : 'Portrait';
  const dialog = useRef<HTMLDialogElement>(null), picker = useRef<HTMLInputElement>(null);
  const drag = useRef<{ left:number; top:number; crop:PortraitCrop } | null>(null);
  const [draft,setDraft] = useState<Portrait>();
  const [initial,setInitial] = useState<PortraitCrop>(centeredPortrait);
  const [size,setSize] = useState({width:0,height:0});
  const [busy,setBusy] = useState(false), [error,setError] = useState('');
  const original = companionPortrait({...companion,avatar:undefined});
  const originalUrl = botAssetUrl(original.url);
  const defaultCrop = linked && companion.avatar ? centeredPortrait : original.crop ?? centeredPortrait;
  const currentUrl = linked ? botAssetUrl(companionPortrait(companion).url) : originalUrl;
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    let active = true;
    async function load() {
      const result = linked ? undefined : await api.request({type:'companion.portrait.get',companionId});
      if (!active) return;
      if (result && !result.ok) throw Error(result.error);
      const saved = result?.portrait, crop = saved?.crop ?? defaultCrop;
      setInitial(crop);
      setDraft({url:saved?.source ?? currentUrl, crop, revision:saved?.revision ?? 'default', mode:'current'});
    }
    void load().catch(reason => { if (active) setError(String(reason)); });
    return () => { active = false; };
  }, [api, companionId, linked, currentUrl, defaultCrop]);
  const crop = draft?.crop ?? centeredPortrait;
  const rect = portraitRect(size.width,size.height,crop);
  const ready = size.width > 0 && !!draft;
  const centered = sameCrop(crop, centeredPortrait);
  const originalFrame = draft?.url === originalUrl && sameCrop(crop, defaultCrop);
  const dirty = draft && (draft.mode === 'current' ? !sameCrop(crop, initial) : draft.revision !== 'default' || !originalFrame);
  const canRestore = draft && !originalFrame;
  function adjust(next:PortraitCrop) {
    if (draft && !linked && !busy) setDraft({...draft,crop:next});
  }
  function replace(url:string, mode:Portrait['mode']) {
    if (!draft) return;
    if (url !== draft.url) setSize({width:0,height:0});
    setError(''); setDraft({...draft,mode,url,crop:mode === 'restore' ? defaultCrop : centeredPortrait});
  }
  async function pick(file:File) {
    setBusy(true);
    try { replace(await portraitFromFile(file,zh),'replace'); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }
  async function save() {
    if (!draft || !ready || busy || linked) return;
    setBusy(true); setError('');
    try {
      const expectedRevision = draft.revision;
      const result = await api.request(originalFrame
        ? { type:'companion.avatar',companionId,avatar:null,expectedRevision }
        : { type:'companion.portrait.save',companionId,crop,expectedRevision,
          ...(draft.mode === 'replace' && {source:draft.url}), ...(draft.mode === 'restore' && {useDefault:true}) });
      if (!result.ok) throw Error(result.error);
      changed?.(); close();
    } catch (reason) { setError(String(reason)); setBusy(false); }
  }
  const moveHint = zh ? '拖动图片或使用方向键调整位置' : 'Drag or use the arrow keys to reposition';
  return <dialog className="bot-portrait-dialog" ref={dialog} aria-label={label}
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <header><strong>{companionName(companion)} · {label} <BotSourceTag person={companion} /></strong>
      <button type="button" className="bot-editor-close" aria-label={zh ? '关闭' : 'Close'} disabled={busy} onClick={close}><BotIcon name="close" /></button>
    </header>
    <div className="bot-portrait-frame" tabIndex={linked ? -1 : 0} aria-label={linked ? label : moveHint}
      data-editable={!linked} onPointerDown={event => {
        if (linked || !ready || busy || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { left:event.clientX, top:event.clientY, crop };
      }} onLostPointerCapture={() => { drag.current = null; }}
      onPointerMove={event => {
        const start = drag.current;
        if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const scale = rect.width / event.currentTarget.clientWidth;
        adjust({...crop, x:size.width > rect.width ? clamp(start.crop.x - (event.clientX - start.left)*scale/(size.width-rect.width)) : crop.x,
          y:size.height > rect.height ? clamp(start.crop.y - (event.clientY - start.top)*scale/(size.height-rect.height)) : crop.y});
      }} onKeyDown={event => {
        if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        const step = event.shiftKey ? 0.1 : 0.02;
        adjust({...crop,x:clamp(crop.x + (event.key==='ArrowLeft' ? step : event.key==='ArrowRight' ? -step : 0)),
          y:clamp(crop.y + (event.key==='ArrowUp' ? step : event.key==='ArrowDown' ? -step : 0))});
      }}>
      {draft && <img key={draft.url} src={draft.url} alt={label} draggable={false}
        onLoad={event => setSize({width:event.currentTarget.naturalWidth,height:event.currentTarget.naturalHeight})}
        onError={() => setError(zh ? '无法显示头像，请更换图片。' : 'Could not display the portrait. Choose another image.')}
        style={{width:size.width/rect.width*100+'%',left:-rect.left/rect.width*100+'%',top:-rect.top/rect.height*100+'%'}} />}
      {!ready && !error && <span role="status">{zh ? '加载中…' : 'Loading…'}</span>}
    </div>
    {linked && <p>{zh ? '请在来源设备上调整或更换头像。' : 'Change the portrait on its source device.'}</p>}
    {!linked && <>
      <div className="bot-portrait-zoom">
        <label>{zh ? '缩放' : 'Zoom'}<input type="range" min="1" max="8" step="0.01" value={crop.zoom} disabled={!ready || busy}
          onChange={event => adjust({...crop,zoom:Number(event.target.value)})} /></label>
        <output>{Math.round(crop.zoom * 100)}%</output>
        <button type="button" disabled={!ready || busy || centered} onClick={() => adjust(centeredPortrait)}>{zh ? '重置取景' : 'Recenter'}</button>
      </div>
      <p>{moveHint}</p>
      <footer>
        <input ref={picker} type="file" hidden accept="image/png,image/jpeg,image/webp" aria-label={zh ? '更换头像' : 'Change portrait'}
          onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void pick(file); }} />
        <button type="button" disabled={busy || !draft} onClick={() => picker.current?.click()}><BotIcon name="image" />{zh ? '更换头像' : 'Change'}</button>
        <button type="button" disabled={busy || !canRestore} onClick={() => replace(originalUrl,'restore')}>
          {builtinBotCompanion(companionId) ? zh ? '恢复原头像' : 'Restore original' : zh ? '恢复默认头像' : 'Restore default'}
        </button>
        <button type="button" className="bot-editor-primary" disabled={busy || !ready || !dirty} onClick={() => void save()}>{zh ? '保存头像' : 'Save'}</button>
      </footer>
    </>}
    {error && <p className="bot-error" role="alert">{error}</p>}
  </dialog>;
}
