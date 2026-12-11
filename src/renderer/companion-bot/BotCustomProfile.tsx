import { useRef, useState } from 'react';
import type { BotCompanion, WorldlineBoxBotApi } from '../../shared/companion-bot';
import { centeredPortrait } from '../../shared/companion-portrait';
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

export function BotCustomProfile({ api, companion, zh, changed }: {
  api: WorldlineBoxBotApi; companion: BotCompanion; zh: boolean; changed?(): void;
}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const companionId = companion.id;
  async function run(action: () => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }
  return <div className="bot-custom-profile">
    <PortraitActions zh={zh} busy={busy} hasAvatar={!!companion.avatar}
      onPick={file => void run(async () => {
        const current = await api.request({ type: 'companion.portrait.get', companionId });
        if (!current.ok) throw Error(current.error);
        const source = await portraitFromFile(file, zh);
        const result = await api.request({ type: 'companion.portrait.save', companionId, source, crop: centeredPortrait, expectedRevision: current.portrait?.revision });
        if (!result.ok) throw Error(result.error);
        changed?.();
      })}
      onRemove={() => void run(async () => {
        const result = await api.request({ type: 'companion.avatar', companionId, avatar: null });
        if (!result.ok) throw Error(result.error);
        changed?.();
      })} />
    {error && <p role="alert">{error}</p>}
  </div>;
}
