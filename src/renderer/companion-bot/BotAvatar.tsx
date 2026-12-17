import { useState } from 'react';
import type { BotCompanion, BotCompanionPresence } from '../../shared/companion-bot';
import { builtinBotCompanion } from '../../shared/builtin-bot-companions';
import { BotIcon } from './BotIcon';
import { BotPresenceDot } from './BotPresence';

export function botAssetUrl(path: string): string { return new URL(path, document.baseURI).href; }
export function companionPortrait(companion: BotCompanion) {
  return builtinBotCompanion(companion.linked?.agent??companion.id)?.portrait ?? { url: companion.avatar || 'companion-bot/builtins/huan-white/portrait.png' };
}

export function BotPortraitImage({ url, fallback }: { url: string; fallback: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? fallback : <img alt="" src={botAssetUrl(url)} draggable={false} onError={() => setFailed(true)} />;
}

export function BotAvatar({ companion, name, symbol, large = false, presence, locale }: { companion?: BotCompanion; name?: string; symbol?: string; large?: boolean; presence?: BotCompanionPresence; locale?: 'zh-CN' | 'en' }) {
  const device=companion?.linked?.agent==='@device';
  const portrait = !device && companion && companionPortrait(companion);
  const fallback = symbol ?? (companion?.name ?? name ?? '?').slice(0, 1);
  return <span className={`bot-avatar${large ? ' bot-avatar-large' : ''}${portrait ? ' has-portrait' : ''}${presence ? ' has-presence' : ''}`} aria-hidden="true">
    {device ? <BotIcon name={companion?.linked?.phone?'mobile':'desktop-pet'}/> : portrait ? <BotPortraitImage key={portrait.url} url={portrait.url} fallback={fallback} /> : fallback}
    {presence && <BotPresenceDot presence={presence} locale={locale} enabled={companion?.enabled} />}
  </span>;
}
