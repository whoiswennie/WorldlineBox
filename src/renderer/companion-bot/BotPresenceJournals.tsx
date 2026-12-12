import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { WorldlineBoxBotApi } from '../../shared/companion-bot';
import type { BotMemoryCatalogItem, BotMemoryFullNote } from '../../shared/companion-bot-memory';
import { BotIcon } from './BotIcon';
import { botTime, exactLocalTime } from './bot-date';
import './bot-presence-journals.css';

type Props = { api: WorldlineBoxBotApi; companionId: string; conversationId: string; day: string; zh: boolean; openSources(id?: string): void; onJournalChange?(id: string, deleted: boolean): void };
type Page = { items: BotMemoryCatalogItem[]; nextCursor?: string };
type Notice = { text: string; error?: boolean };
type JournalMode = 'read' | 'edit' | 'forget';

function journalTitle(item: BotMemoryCatalogItem, zh: boolean) {
  return item.tags?.includes('一日回顾') ? (zh ? '一日回顾' : 'Daily review') : (zh ? '时段手记' : 'Interval journal');
}

// The writer prefixes its own dated interval heading. Display that interval
// separately while preserving a user's custom heading or edited first line.
function journalParts(content = '') {
  const heading = /^\d{4}-\d{2}-\d{2} (?:时段手记|一日回顾)（([^）\n]+)）\r?\n/u.exec(content);
  return { interval: heading?.[1], body: heading ? content.slice(heading[0].length) : content };
}

function JournalEntry({ api, companionId, conversationId, zh, openSources, item, mode, setMode, updated }: Props & {
  item: BotMemoryCatalogItem; mode: JournalMode; setMode(value: JournalMode): void; updated(deleted: boolean): void;
}) {
  const { id } = item;
  const [note, setNote] = useState<BotMemoryFullNote>();
  const [text, setText] = useState(''), [notice, setNotice] = useState<Notice>();
  const [revision, setRevision] = useState(0), [pending, setPending] = useState(false);
  const lock = useRef(false);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const reply = await api.request({ type: 'memory.note', conversationId, companionId, id });
        const next = reply.memory as BotMemoryFullNote | undefined;
        if (!reply.ok || next?.id !== id || typeof next.content !== 'string' || !/^[a-f0-9]{32}$/u.test(next.checksum))
          throw Error(reply.error || (zh ? '无法读取当前版本的手记。' : 'Could not read this journal version.'));
        if (alive) { setNote(next); setText(next.content); }
      } catch (reason) {
        if (alive) setNotice({ text: reason instanceof Error ? reason.message : String(reason), error: true });
      }
    })();
    return () => { alive = false; };
  }, [api, companionId, conversationId, id, revision, zh]);

  async function save() {
    if (lock.current || !note || mode === 'read') return;
    lock.current = true; setPending(true); setNotice(undefined);
    try {
      const scope = { companionId, conversationId, id }, deleting = mode === 'forget';
      const reply = await api.request(deleting ? { type: 'memory.forget', ...scope }
        : { type: 'memory.update', ...scope, expectedChecksum: note.checksum, content: text, tags: note.tags });
      const receipt = reply.memory as { id?: string; state?: string; forgotten?: boolean } | undefined;
      if (!reply.ok) throw Error(reply.error || (zh ? '记忆操作失败。' : 'Memory update failed.'));
      if (receipt?.state === 'conflict') throw Error(zh ? '手记已被修改。请重新读取后再编辑。' : 'This entry changed. Reload before editing.');
      if (receipt?.id !== id || (deleting ? receipt.forgotten !== true : receipt.state !== 'indexed'))
        throw Error(zh ? '记忆操作尚未确认，请重新读取以核实结果。' : 'The memory operation is unconfirmed. Reload to verify.');
      setMode('read'); setNotice({ text: zh ? '已更新记忆索引' : 'Memory index updated' });
      if (!deleting) { setNote(undefined); setRevision(n => n + 1); }
      updated(deleting);
    } catch (reason) {
      setNotice({ text: reason instanceof Error ? reason.message : String(reason), error: true });
    } finally { lock.current = false; setPending(false); }
  }

  const entry = note ?? item;
  const { interval, body } = journalParts(entry.content);
  const stamp = new Date(entry.createdAt);
  return <article className="bot-presence-journal-entry">
    <div className="journal-entry-heading">
      <h3>{journalTitle(entry, zh)}</h3>
      <div className="journal-entry-meta">
        {interval && <span>{interval}</span>}
        {Number.isFinite(stamp.getTime()) && <time dateTime={entry.createdAt} title={exactLocalTime(stamp)}>
          {zh ? '写入于 ' : 'Saved '}{botTime(stamp, zh)}</time>}
        {entry.indexState === 'indexed' && <span className="journal-index"><BotIcon name="check" />{zh ? '已入记忆' : 'Indexed'}</span>}
      </div>
    </div>
    {note ? <>
      {mode === 'edit' ? <label className="journal-field">{zh ? '手记正文' : 'Journal text'}
        <textarea autoFocus rows={8} disabled={pending} maxLength={24000} value={text} onChange={e => setText(e.target.value)} />
      </label> : <div className="journal-prose">{body}</div>}
      {mode === 'forget' && <div className="journal-confirm">
        <strong>{zh ? '撤回这篇手记？' : 'Withdraw this entry?'}</strong>
        <p>{zh ? '从 VCP 撤回这篇手记及依赖它的记忆。' : 'Withdraw this entry and memories derived from it in VCP.'}</p>
      </div>}
      <div className="journal-actions">
        {mode === 'read' ? <>
          <button type="button" className="journal-action" onClick={() => openSources(note.sourceEventId)}><BotIcon name="frame" />{zh ? '查看观察依据' : 'View source observations'}</button>
          <button type="button" className="journal-action" onClick={() => { setNotice(undefined); setMode('edit'); }}><BotIcon name="edit" />{zh ? '编辑手记' : 'Edit journal'}</button>
          <button type="button" className="journal-action journal-withdraw" onClick={() => { setNotice(undefined); setMode('forget'); }}>{zh ? '撤回手记' : 'Withdraw journal'}</button>
        </> : <>
          <button type="button" className={'journal-action ' + (mode === 'forget' ? 'journal-danger' : 'journal-save')}
            disabled={pending || (mode === 'edit' && !text.trim())} onClick={() => void save()}>
            {mode === 'forget' ? (zh ? '确认撤回' : 'Confirm withdrawal') : (zh ? '保存手记' : 'Save journal')}</button>
          <button type="button" className="journal-action" disabled={pending} onClick={() => { setText(note.content); setMode('read'); setNotice(undefined); }}>{zh ? '取消' : 'Cancel'}</button>
        </>}
      </div>
    </> : !notice && <p className="journal-message">{zh ? '正在读取手记…' : 'Loading journal…'}</p>}
    {notice && <div className="journal-notice" data-error={!!notice.error} role="status">
      {!notice.error && <BotIcon name="check" />}{notice.text}
      {notice.error && <button type="button" className="journal-action" disabled={pending} onClick={() => {
        setNotice(undefined); setNote(undefined); setMode('read'); setRevision(n => n + 1);
      }}>{zh ? '重新读取' : 'Reload'}</button>}
    </div>}
  </article>;
}

export function BotPresenceJournals(props: Props & { rail: HTMLElement | null }) {
  const { api, companionId, conversationId, day, zh } = props;
  const container = useRef<HTMLElement>(null);
  const [wide, setWide] = useState(false);
  const twoColumns = wide && !!props.rail;
  const [cursors, setCursors] = useState<Array<string | undefined>>([undefined]), [selected, setSelected] = useState('');
  // A catalog poll or window resize must not replace the entry being edited.
  const [action, setAction] = useState<{ item: BotMemoryCatalogItem; mode: Exclude<JournalMode, 'read'> }>();
  const [page, setPage] = useState<Page>();
  const [error, setError] = useState(''), [refresh, setRefresh] = useState(0);
  const cursor = cursors.at(-1);
  useEffect(() => {
    const element = container.current?.parentElement;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([size]) => { if (size) setWide(size.contentRect.width > 720); });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let alive = true, timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const reply = await api.request({ type: 'presence.learning.diaries', companionId, conversationId, day, cursor });
        const next = reply.memory as Page | undefined;
        if (!reply.ok || !Array.isArray(next?.items)) throw Error(reply.error || (zh ? '手记目录暂不可用。' : 'Journal list unavailable.'));
        if (alive) { setPage(next); setError(''); }
      } catch (reason) { if (alive) setError(reason instanceof Error ? reason.message : String(reason)); }
      if (alive) timer = setTimeout(() => void read(), 30000);
    };
    void read();
    return () => { alive = false; clearTimeout(timer); };
  }, [api, companionId, conversationId, day, cursor, refresh, zh]);
  const current = action?.item ?? (error ? undefined : page?.items.find(item => item.id === selected) ?? (twoColumns ? page?.items[0] : undefined));
  function select(id: string) {
    setSelected(id);
    if (action?.item.id !== id) setAction(undefined);
  }
  function changePage(next: Array<string | undefined>) { select(''); setPage(undefined); setCursors(next); }
  const refreshLabel = zh ? '刷新手记' : 'Refresh journals';
  const empty = <div className="journal-empty"><BotIcon name="file" /><p>{zh ? '这个日期还没有已入记忆的陪伴手记。' : 'No companion journals indexed for this date yet.'}</p></div>;
  const catalog = <nav className="journal-catalog" aria-label={zh ? '手记目录' : 'Journal contents'}>
        <div className="journal-catalog-heading"><h3>{zh ? '手记目录' : 'Journal contents'}</h3>
          <button type="button" className="journal-icon-button" aria-label={refreshLabel} title={refreshLabel} onClick={() => setRefresh(n => n + 1)}><BotIcon name="replay" /></button>
        </div>
        {error ? <p role="alert" className="journal-message">{error}</p> : !page ? <p className="journal-message">{zh ? '正在读取…' : 'Loading…'}</p>
          : !page.items.length ? !twoColumns && empty
          : <ul className="journal-rows" key={cursor}>{page.items.map(item => {
            const preview = journalParts(item.content?.slice(0, 200));
            return <li key={item.id}><button type="button" className="journal-row" aria-current={current?.id === item.id ? 'true' : undefined} onClick={() => select(item.id)}>
              <span className="journal-row-meta"><strong>{journalTitle(item, zh)}</strong><time dateTime={item.createdAt}>{preview.interval ||
                new Date(item.createdAt).toLocaleTimeString(zh ? 'zh-CN' : 'en-GB', { hour: '2-digit', minute: '2-digit' })}</time></span>
              {preview.body && <span className="journal-excerpt">{preview.body}</span>}
            </button></li>;
          })}</ul>}
        {(cursors.length > 1 || page?.nextCursor) && <div className="journal-pagination">
          {cursors.length > 1 && <button type="button" className="journal-action" onClick={() => changePage(cursors.slice(0, -1))}><BotIcon name="chevron-left" />{zh ? '上一页手记' : 'Previous journals'}</button>}
          {page?.nextCursor && <button type="button" className="journal-action" onClick={() => changePage([...cursors, page.nextCursor])}>{zh ? '下一页手记' : 'Next journals'}<BotIcon name="chevron-right" /></button>}
        </div>}
      </nav>;
  return <section className="bot-presence-journals" ref={container} aria-label={zh ? '正式手记' : 'Published journals'}>
    {twoColumns && props.rail ? createPortal(catalog, props.rail) : !current && catalog}
    {(twoColumns || current) && <div className="journal-reader" key={current?.id}>
        {!twoColumns && error && <p role="alert" className="journal-message">{error}</p>}
        {!current && page && !page.items.length && !error && empty}
        {current ? <>
          {!twoColumns && <button type="button" className="journal-back journal-action" onClick={() => select('')}><BotIcon name="chevron-left" />{zh ? '返回手记目录' : 'Back to journals'}</button>}
          <JournalEntry {...props} key={current.id} item={current} mode={action?.mode ?? 'read'} setMode={mode => {
            if (mode === 'read') setAction(active => active === action ? undefined : active);
            else { setSelected(current.id); setAction({ item: current, mode }); }
          }} updated={deleted => {
            props.onJournalChange?.(current.id, deleted);
            if (deleted) setSelected(id => id === current.id ? '' : id);
            setRefresh(n => n + 1);
          }} />
        </> : !!page?.items.length && !error && <div className="journal-pick">
          <BotIcon name="file" /><p>{zh ? '选择一篇手记，阅读正文' : 'Select a journal entry to read'}</p>
        </div>}
      </div>}
  </section>;
}
