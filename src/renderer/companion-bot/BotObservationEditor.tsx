import { useRef, useState } from 'react';
import type { BotPresenceObservation, BotPresenceObservationEditInput, WorldlineBoxBotApi } from '../../shared/companion-bot';

type Props = { api: WorldlineBoxBotApi; conversationId: string; companionId: string; day: string; zh: boolean;
  row: BotPresenceObservation; editable: boolean; changed(): void };

export function BotObservationEditor({ api, conversationId, companionId, day, row, editable, zh, changed }: Props) {
  const [form, setForm] = useState<{ action: 'correct' | 'annotate' | 'delete'; revision: number; text: string }>();
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  if (row.kind === 'journal' || !row.batchId) return null;
  const revision = row.editRevision ?? 0;
  const target = { id: row.id, kind: row.kind, batchId: row.batchId, revision };
  const submit = async (edit: BotPresenceObservationEditInput) => {
    if (sending.current) return;
    sending.current = true; setBusy(true); setFeedback('');
    try {
      const reply = await api.request({ type: 'presence.learning.edit', conversationId, companionId, day, edit });
      if (!reply.ok) throw Error(reply.error || (zh ? '修改未完成。' : 'Change was not saved.'));
      setFeedback(zh ? '已保存' : 'Saved'); setForm(undefined); changed();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : String(error));
      changed();
    } finally { sending.current = false; setBusy(false); }
  };
  const start = (action: 'annotate' | 'correct' | 'delete') => {
    setFeedback('');
    setForm({ action, revision, text: action === 'correct' ? row.text ?? '' : row.annotation ?? '' });
  };
  return <>
    {row.excluded && <small className="bot-observation-flag">{row.inheritedExclusion ? (zh ? '所属录像已排除' : 'Parent recording excluded') : (zh ? '已排除学习' : 'Excluded from learning')}</small>}
    {row.corrected && <details><summary>{zh ? '已校正 · 查看自动原稿' : 'Corrected · show original'}</summary><p>{row.originalText}</p></details>}
    {row.annotation && <p className="bot-observation-annotation">{zh ? '我的批注 · ' : 'My annotation · '}{row.annotation}</p>}
    {editable && <details className="bot-observation-editor">
      <summary>{zh ? '管理这条资料' : 'Manage record'}</summary>
      {!form ? <div className="bot-observation-group-actions">
        <button type="button" disabled={busy} onClick={() => start('annotate')}>{zh ? '编辑批注' : 'Edit annotation'}</button>
        {row.kind === 'audio' && <button type="button" disabled={busy} onClick={() => start('correct')}>{zh ? '校正转写' : 'Correct transcript'}</button>}
        <button type="button" disabled={busy || row.inheritedExclusion} onClick={() => void submit({ ...target, action: 'include', included: !!row.excluded })}>
          {row.excluded ? (zh ? '恢复纳入学习' : 'Include in learning') : (zh ? '排除学习' : 'Exclude from learning')}</button>
        <button type="button" disabled={busy} onClick={() => start('delete')}>{zh ? '移除资料' : 'Remove record'}</button>
      </div> : <div>
        {form.action === 'delete' ? <p>{row.kind === 'message' ? (zh ? '从这批观察中移除这条消息。私聊中的原消息会保留。' : 'Remove this reference from the observations. The chat message will remain.')
          : row.kind === 'clip' ? (zh ? '移除此段录像、关联的音稿和拼图。' : 'Remove this recording, its transcript and frame sheets.')
          : (zh ? '从观察资料中永久移除这一条记录。' : 'Permanently remove this observation record.')}</p>
        : <label>{form.action === 'correct' ? (zh ? '校正后的文字' : 'Corrected text') : (zh ? '整理批注' : 'Annotation')}
          <textarea rows={3} maxLength={2000} disabled={busy} value={form.text} onChange={e => setForm({ ...form, text: e.target.value })} /></label>}
        <div className="bot-observation-group-actions">
          <button type="button" disabled={busy} onClick={() => void submit(form.action === 'delete'
            ? { ...target, revision: form.revision, action: 'delete' }
            : { ...target, revision: form.revision, action: form.action, text: form.text })}>
            {form.action === 'delete' ? (zh ? '确认移除' : 'Confirm removal') : (zh ? '保存修改' : 'Save changes')}</button>
          {form.action === 'correct' && row.corrected && <button type="button" disabled={busy} onClick={() => void submit({ ...target, action: 'correct', revision: form.revision, text: '' })}>
            {zh ? '恢复自动原稿' : 'Restore original'}</button>}
          <button type="button" disabled={busy} onClick={() => { setForm(undefined); setFeedback(''); }}>{zh ? '取消' : 'Cancel'}</button>
        </div>
      </div>}
      {feedback && <p role="status">{feedback}</p>}
    </details>}
  </>;
}
