import { useState } from 'react';
import type { BotCompanion, WorldlineBoxBotApi } from '../../shared/companion-bot';
import { centeredPortrait, type PortraitDraft } from '../../shared/companion-portrait';
import { portraitFromFile } from './portrait-file';
import { BotPortraitCrop } from './BotPortraitCrop';
import { BotAvatar } from './BotAvatar';

export function BotCustomProfile({ api, companion, zh, changed }: {
  api: WorldlineBoxBotApi; companion: BotCompanion; zh: boolean; changed?(): void;
}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [draft, setDraft] = useState<(PortraitDraft & { revision?:string; replace?:boolean })>();
  const companionId = companion.id;
  async function run(action: () => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }
  async function edit(file?: File) {
    const current = await api.request({ type:'companion.portrait.get', companionId });
    if (!current.ok) throw Error(current.error);
    if (file) setDraft({ source:await portraitFromFile(file, zh), crop:centeredPortrait, replace:true, revision:current.portrait?.revision });
    else if (current.portrait) setDraft(current.portrait);
  }
  async function save(reset = false) {
    if (!draft && !reset) return;
    const result = await api.request(reset ? { type:'companion.avatar', companionId, avatar:null }
      : { type:'companion.portrait.save', companionId, crop:draft!.crop, ...(draft!.replace && {source:draft!.source}), expectedRevision:draft!.revision });
    if (!result.ok) throw Error(result.error);
    setDraft(undefined); changed?.();
  }
  return <section className="bot-custom-profile">
    <BotAvatar companion={companion} />
    <label>{zh ? '更换头像' : 'Change portrait'}<input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy}
      onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void run(() => edit(file)); }} /></label>
    {companion.avatar && !draft && <><button type="button" disabled={busy} onClick={() => void run(() => edit())}>{zh ? '调整取景' : 'Adjust framing'}</button>
      <button type="button" disabled={busy} onClick={() => void run(() => save(true))}>{zh ? '恢复幻的头像' : 'Restore Huan portrait'}</button></>}
    {draft && <><BotPortraitCrop draft={draft} zh={zh} disabled={busy} onCrop={crop => setDraft({...draft,crop})}/>
      <button type="button" disabled={busy} onClick={() => setDraft(undefined)}>{zh ? '取消调整' : 'Cancel framing'}</button>
      <button type="button" disabled={busy} onClick={() => void run(() => save())}>{zh ? '保存头像' : 'Save portrait'}</button></>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
