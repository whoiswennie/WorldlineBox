import { useState } from 'react';
import type { BotCompanion, BotCompanionPresence } from '../../shared/companion-bot';
import { builtinBotCompanion, type BotPortrait } from '../../shared/builtin-bot-companions';
import { BotIcon } from './BotIcon';
import { BotPresenceDot } from './BotPresence';

export function botAssetUrl(path: string): string { return new URL(path, document.baseURI).href; }
export function companionPortrait(companion: BotCompanion): BotPortrait {
  if (companion.avatar) return { url:companion.avatar };
  return builtinBotCompanion(companion.linked?.agent??companion.id)?.portrait ?? { url: 'companion-bot/builtins/huan-white/portrait.png' };
}

export function BotPortraitImage({ url, crop, fallback }: BotPortrait & { fallback: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return fallback;
  // Scale about the same point as object-fit so the thumbnail matches portraitRect.
  const position = crop && `${crop.x * 100}% ${crop.y * 100}%`;
  const image = <img alt="" src={botAssetUrl(url)} draggable={false} onError={() => setFailed(true)}
    style={crop && { objectPosition: position, transformOrigin: position, transform: `scale(${crop.zoom})`, borderRadius: 0 }} />;
  return crop ? <span style={{display:'block',position:'relative',width:'100%',height:'100%',overflow:'hidden',borderRadius:'inherit'}}>{image}</span> : image;
}

export function BotAvatar({ companion, name, symbol, large = false, presence, linkedOnline, locale }: { companion?: BotCompanion; name?: string; symbol?: string; large?: boolean; presence?: BotCompanionPresence; linkedOnline?: boolean; locale?: 'zh-CN' | 'en' }) {
  const device=companion?.linked?.agent==='@device';
  const portrait = !device && companion && companionPortrait(companion);
  const fallback = symbol ?? (companion?.name ?? name ?? '?').slice(0, 1);
  return <span className={`bot-avatar${large ? ' bot-avatar-large' : ''}${portrait ? ' has-portrait' : ''}${presence || linkedOnline ? ' has-presence' : ''}`} aria-hidden="true">
    {device ? <BotIcon name={companion?.linked?.phone?'mobile':'desktop-pet'}/> : portrait ? <BotPortraitImage key={portrait.url} {...portrait} fallback={fallback} /> : fallback}
    {linkedOnline && <span className="bot-presence-dot" data-presence="idle" title={locale === 'en' ? 'Online' : '在线'} />}
    {presence && <BotPresenceDot presence={presence} locale={locale} enabled={companion?.enabled} />}
  </span>;
}
