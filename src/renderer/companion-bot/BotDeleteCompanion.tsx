import { useEffect, useRef, useState } from 'react';
import type { BotCompanion, BotDataCleanup, WorldlineBoxBotApi } from '../../shared/companion-bot';

export function BotDeleteCompanion({ api, companion, zh, onClose, onDeleted }: {
  api: WorldlineBoxBotApi; companion: BotCompanion; zh: boolean; onClose(): void; onDeleted(): void;
}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const pending = useRef(false), requestId = useRef('');
  const [job, setJob] = useState<BotDataCleanup>();
  const jobId = job?.id;
  const completed = useRef(onDeleted);
  useEffect(() => { completed.current = onDeleted; }, [onDeleted]);
  useEffect(() => {
    if (!jobId) return;
    let disposed = false;
    const timer = setInterval(async () => {
      try {
        const {cleanup} = await api.request({type:'companion.data.clear.status',companionId:companion.id});
        if (disposed || cleanup?.id !== jobId) return;
        if (cleanup.status === 'completed') completed.current();
        else setJob(cleanup);
      } catch { /* Main retains and retries the cleanup while the dialog is closed or offline. */ }
    },1000);
    return () => { disposed = true; clearInterval(timer); };
  }, [api,companion.id,jobId]);
  async function remove() {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError('');
    try {
      requestId.current ||= crypto.randomUUID();
      const result = await api.request({ type: 'companion.delete', companionId: companion.id, requestId: requestId.current });
      if (!result.ok || !result.cleanup) throw Error(result.error || (zh ? '未能开始删除。' : 'Could not start deletion.'));
      if (result.cleanup.status === 'completed') onDeleted();
      else { setJob(result.cleanup); setBusy(false); }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      pending.current = false; setBusy(false);
    }
  }
  const title = zh ? '删除伙伴' : 'Delete companion';
  return <div className="bot-modal-backdrop bot-delete-backdrop"><section className="bot-modal bot-delete-confirm" role="alertdialog" aria-modal="true" aria-label={title}
    onKeyDown={e => { if (e.key === 'Escape' && !busy) { e.stopPropagation(); onClose(); } }}>
    <h2>{title} · {companion.name}</h2>
    {job ? <><p role="status">{job.status === 'retrying' ? (zh ? '清理进度已保存，正在后台重试。' : 'Progress saved. Cleanup will retry automatically.') : (zh ? '正在后台删除伙伴及关联资料。' : 'Deleting the companion and associated data.')}</p>
      <footer><button type="button" onClick={onClose}>{zh ? '关闭' : 'Close'}</button></footer></> : <><p>{zh ? '将永久删除这位伙伴及其聊天记录、知识库和 DSH 工作区。此操作无法撤销。' : 'This permanently deletes the companion, their chats, knowledge and DSH workspace.'}</p>
    {error && <p role="alert">{error}</p>}
    <footer><button autoFocus type="button" disabled={busy} onClick={onClose}>{zh ? '取消' : 'Cancel'}</button>
    <button type="button" className="bot-data-clear-danger" disabled={busy} onClick={() => void remove()}>{zh ? '确认永久删除' : 'Delete permanently'}</button></footer></>}
  </section></div>;
}
