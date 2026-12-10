import { useState } from 'react';
import type { BotCompanion, WorldlineBoxBotApi } from '../../shared/companion-bot';
import { BotAvatar } from './BotAvatar';

export function BotCustomProfile({ api, companion, zh, changed, close }: {
  api: WorldlineBoxBotApi; companion: BotCompanion; zh: boolean; changed?(): void; close(): void;
}) {
  const [confirm, setConfirm] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function run(action: () => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }
  async function changeAvatar(file?: File) {
    let avatar: string | null = null;
    if (file) {
      const image = await createImageBitmap(file);
      try {
        const side = Math.min(image.width, image.height), canvas = document.createElement('canvas');
        canvas.width = canvas.height = 144;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw Error(zh ? '无法读取图片。' : 'Could not read the image.');
        ctx.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 144, 144);
        avatar = canvas.toDataURL('image/png');
      } finally { image.close(); }
    }
    const result = await api.request({ type: 'companion.avatar', companionId: companion.id, avatar });
    if (!result.ok) throw Error(result.error);
    changed?.();
  }
  return <section className="bot-custom-profile">
    <BotAvatar companion={companion} />
    <label>{zh ? '更换头像' : 'Change portrait'}<input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy}
      onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void run(() => changeAvatar(file)); }} /></label>
    {companion.avatar && <button type="button" disabled={busy} onClick={() => void run(() => changeAvatar())}>{zh ? '恢复幻的头像' : 'Restore Huan portrait'}</button>}
    {confirm ? <div role="alert"><p>{zh ? `永久删除「${companion.name}」及其聊天记录、知识库和 DSH 工作区？` : `Permanently delete ${companion.name}, their chats, knowledge and DSH workspace?`}</p>
      <button type="button" disabled={busy} onClick={() => setConfirm(false)}>{zh ? '取消' : 'Cancel'}</button>
      <button type="button" className="bot-data-clear-danger" disabled={busy} onClick={() => void run(async () => {
        const result = await api.request({ type: 'companion.delete', companionId: companion.id, requestId: crypto.randomUUID() });
        if (!result.ok) throw Error(result.error);
        close();
      })}>{zh ? '确认永久删除' : 'Delete permanently'}</button></div>
    : <button type="button" disabled={busy} className="bot-data-clear-danger" onClick={() => setConfirm(true)}>{zh ? '删除伙伴' : 'Delete companion'}</button>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
