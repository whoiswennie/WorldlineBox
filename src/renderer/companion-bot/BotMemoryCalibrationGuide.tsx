import { useEffect, useMemo, useRef, useState } from 'react';
import type { BotMemoryCatalog, BotMemoryWorkspaceRequest } from '../../shared/companion-bot-memory';
import type { RiverFixInput, RiverFixReport } from '../../shared/companion-river-fix';
import { BotIcon } from './BotIcon';
import { calibrationDraft, linkOptions, passagePreview, usableTag, type CalibrationChoice, type CalibrationSource } from './bot-memory-calibration';

type Props = {
  zh: boolean; busy: boolean; dirty: boolean; status: RiverFixReport;
  conversationId: string; companionId: string;
  call(request: BotMemoryWorkspaceRequest): Promise<unknown>;
  run(input: RiverFixInput): Promise<RiverFixReport>;
  query: string; changeQuery(value: string): void;
  preview(choice: CalibrationChoice): void;
  edit(choice: CalibrationChoice): void;
};
type Term = CalibrationSource & { word: string };
type Geometry = NonNullable<RiverFixReport['geometry']>;
const pageSize = 6;

// On smaller windows the review can be above the chosen journal tag or
// below the list of passages. Move only the scrolling tool, never the shell.
function useReviewPosition(selection?: string | number) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const review = ref.current, pane = review?.closest('.bot-rf-scroll');
    if (selection === undefined || !review || !pane) return;
    const box = review.getBoundingClientRect(), bounds = pane.getBoundingClientRect();
    if (box.top < bounds.top || box.height > bounds.height) pane.scrollTop += box.top - bounds.top - 12;
    else if (box.bottom > bounds.bottom) pane.scrollTop += box.bottom - bounds.bottom + 12;
  }, [selection]);
  return ref;
}

function Review({ zh, busy, dirty, status, preview, edit, choice }: Props & { choice: CalibrationChoice }) {
  const file = status.files?.find(f => f.path.toLowerCase() === calibrationDraft(choice).path.toLowerCase());
  const count = (status.files?.length ?? 0) + (file ? 0 : 1);
  return <div className="bot-cal-review">
    <p>{zh ? '聊到「' + choice.to + '」时，试试能否让伙伴想起「' + choice.from + '」。' :
      'When you ask about “' + choice.to + '”, check whether the companion also recalls “' + choice.from + '”.'}</p>
    <div className="bot-rf-actions">
      <button type="button" className="is-primary" disabled={busy || dirty || status.generation === undefined || !choice.query}
        onClick={() => preview(choice)}><BotIcon name="exchange" />{file ? (zh ? '验证已有草稿' : 'Test saved draft') :
          (zh ? '保存草稿并验证' : 'Save draft and test')}</button>
      <button type="button" disabled={busy} onClick={() => edit(choice)}>{zh ? '高级编辑' : 'Advanced editor'}</button>
      <small>{zh ? '用当前会话的全部 ' + count + ' 份校准做对比，确认发布后才生效。' :
        'Tests all ' + count + ' saved calibrations in this chat. Only publishing makes changes live.'}</small>
    </div>
    {dirty && <p role="alert">{zh ? '关系编辑里还有未保存的修改，请先保存或还原。' : 'Save or reset your changes in the link editor first.'}</p>}
    {status.generation === undefined && <p role="alert">{zh ? '暂时无法核对版本，请重新读取状态。' : 'Version unavailable. Reload status.'}</p>}
  </div>;
}

function DiaryTerms(props: Props) {
  const { zh, conversationId, companionId, call, busy, query } = props;
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState({ text: '', tag: '', pages: [] as string[] });
  const [tags, setTags] = useState<string[]>([]);
  const [catalog, setCatalog] = useState<BotMemoryCatalog>();
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState<Term[]>([]);
  useEffect(() => {
    let retired = false;
    void Promise.resolve().then(async () => {
      if (retired) return;
      setCatalog(undefined); setFailed(false);
      try {
        const result = await call({ type: 'memory.catalog', conversationId, companionId, limit: pageSize,
          query: filter.text || undefined, tag: filter.tag || undefined, cursor: filter.pages.at(-1) }) as BotMemoryCatalog;
        if (!Array.isArray(result?.items) || result.items.some(item => (item.conversationId ?? conversationId) !== conversationId)) throw Error();
        if (retired) return;
        if (!filter.text && !filter.tag && !filter.pages.length && Array.isArray(result.tags)) {
          setTags(result.tags.map(t => t.name).filter(tag => usableTag(tag) && tag.length <= 64));
        }
        setCatalog(result);
      } catch { if (!retired) setFailed(true); }
    });
    return () => { retired = true; };
  }, [call, conversationId, companionId, filter]);
  const [first, second] = picked;
  const review = useReviewPosition(second?.word);
  const next = catalog?.nextCursor;
  const items = catalog?.items.filter(item => item.indexState === 'indexed' && item.checksum && item.tags?.some(usableTag));
  return <section className="bot-cal-journal">
    <header>
      <div><h3><BotIcon name="journal" />{zh ? '从日记里选词' : 'Pick words from the journal'}</h3>
        <p>{zh ? '先选想找回的记忆，再选聊天时会提到的话题。两个词可以来自不同日记。' :
          'Pick a word from the memory, then a topic you ask about. You can use different entries.'}</p></div>
      <form className="bot-cal-filter" onSubmit={e => { e.preventDefault(); setFilter({ ...filter, text: search.trim(), pages: [] }); }}>
        {!!tags.length && <select disabled={busy} aria-label={zh ? '按日记标签筛选' : 'Filter by journal tag'} value={filter.tag}
          onChange={e => setFilter({ tag: e.target.value, text: search.trim(), pages: [] })}>
          <option value="">{zh ? '全部标签' : 'All tags'}</option>
          {tags.map(tag => <option key={tag} value={tag}>{tag}</option>)}
        </select>}
        <input type="search" maxLength={400} value={search} aria-label={zh ? '搜索当前会话日记' : 'Search this journal'}
          disabled={busy} placeholder={zh ? '搜索日记内容' : 'Search journal text'} onChange={e => setSearch(e.currentTarget.value)} />
        <button type="submit" disabled={busy} aria-label={zh ? '搜索日记' : 'Search entries'}><BotIcon name="search" /></button>
      </form>
    </header>
    {first && <div className="bot-cal-picked" ref={review}>
      <div className="bot-rf-actions">
        <span>{zh ? '想起的记忆' : 'Memory'}<b>{first.word}</b></span><BotIcon name="chevron-right" />
        <span>{zh ? '聊天话题' : 'Topic'}<b>{second?.word ?? (zh ? '再选一个词' : 'Pick another word')}</b></span>
        {second && <button type="button" disabled={busy} onClick={() => setPicked([second, first])}><BotIcon name="exchange" />{zh ? '对调' : 'Swap'}</button>}
        <button type="button" disabled={busy} onClick={() => setPicked([])}>{zh ? '重选' : 'Clear'}</button>
      </div>
      {second && <>
        <p>{zh ? '用这个问题验证' : 'Test with'} · {query.trim() || second.word}</p>
        <Review {...props} choice={{ from: first.word, to: second.word, query: query.trim() || second.word, sources: picked }} />
      </>}
    </div>}
    {failed ? <p role="alert">{zh ? '无法读取当前会话的日记。' : 'Could not read this journal.'}
      <button type="button" onClick={() => setFilter({ ...filter })}>{zh ? '重试' : 'Retry'}</button></p> :
      !catalog ? <p role="status">{zh ? '正在读取日记…' : 'Loading entries…'}</p> :
      !items?.length ? <div className="bot-cal-empty">
        <BotIcon name="journal" />
        <p>{filter.text || filter.tag ? (zh ? '没找到带可用标签的日记，试试其他关键词。' : 'No tagged entries found. Try another search.') :
          catalog.items.length || filter.pages.length ? (zh ? '这一页没有可用的词。只有已索引且有标签的日记可以选词。' : 'Only indexed entries with tags are eligible. None on this page.') :
          (zh ? '这段会话还没有日记。先到「日记」写下经历并加上标签，索引完成后就能在这里选词。' :
            'This chat has no journal entries yet. Add an entry with tags in Journal and wait for indexing.')}</p>
      </div> :
      <div className="bot-cal-entries">{items.map(item => {
        const words = [...new Set(item.tags.filter(usableTag))].sort((a, b) => Number(b === filter.tag) - Number(a === filter.tag));
        const term = (word: string) => {
          const selected = picked.some(t => t.word === word);
          return <button type="button" key={word} disabled={busy} aria-pressed={selected} title={word}
            onClick={() => setPicked(selected ? picked.filter(t => t.word !== word) :
              [...picked.slice(0, 1), { word, id: item.id, checksum: item.checksum }])}>{word}</button>;
        };
        const when = new Date(item.createdAt);
        return <article key={item.id}>
          <time><BotIcon name="journal" />{Number.isFinite(when.getTime()) ? when.toLocaleDateString(zh ? 'zh-CN' : 'en', { year: 'numeric', month: 'short', day: 'numeric' }) : ''}</time>
          <p title={item.content}>{passagePreview(item.content ?? '')}</p>
          <div className="bot-cal-terms">{words.slice(0, 4).map(term)}
            {words.length > 4 && <details><summary>{zh ? '更多' : 'More'} · {words.length - 4}</summary>
              <div className="bot-cal-terms">{words.slice(4).map(term)}</div></details>}
          </div>
        </article>;
      })}</div>}
    {(filter.pages.length > 0 || next) && <footer>
      <button type="button" disabled={busy || !filter.pages.length} onClick={() => setFilter({ ...filter, pages: filter.pages.slice(0, -1) })}>
        <BotIcon name="chevron-left" />{zh ? '上一页' : 'Previous'}</button>
      <span>{filter.pages.length + 1}</span>
      <button type="button" disabled={busy || !next} onClick={() => next && setFilter({ ...filter, pages: [...filter.pages, next] })}>
        {zh ? '下一页' : 'Next'}<BotIcon name="chevron-right" /></button>
    </footer>}
  </section>;
}

function Passages(props: Props & { data: Geometry; back(): void }) {
  const { zh, busy, query, data, back } = props;
  const rows = useMemo(() => data.rows.map(row => ({ row, links: linkOptions(data, row, query) })), [data, query]);
  const [selection, setSelection] = useState<{ chunkId: number; link: number }>();
  const review = useReviewPosition(selection?.chunkId);
  const current = rows.find(item => item.row.chunkId === selection?.chunkId);
  const option = current?.links[selection?.link ?? 0];
  const eligible = rows.filter(item => item.links.length);
  const count = rows.length - eligible.length;
  return <section className="bot-cal-matches">
    <header><h3>{zh ? '想让伙伴想起哪一段？' : 'Which passage should come to mind?'}</h3>
      <button type="button" onClick={back} disabled={busy}><BotIcon name="journal" />{zh ? '从日记里选词' : 'Pick journal words'}</button></header>
    {!eligible.length ? <p role="status">{!rows.length ? (zh ? '这个问题没有找到记忆。' : 'No memories matched.') :
      (zh ? '这些片段没有测到可新增的关联。' : 'No new links were measured for these passages.')}
      {zh ? ' 换个问法，或直接从日记里选两个词。' : ' Rephrase or pick two journal words.'}</p> : <>
      <p>{zh ? '找到 ' + rows.length + ' 个片段，' + eligible.length + ' 个可以试着关联。' : eligible.length + ' of ' + rows.length + ' passages have links to try.'}
        {data.sampled && (zh ? ' 这里展示部分可选词组。' : ' Showing a sample of word pairs.')}</p>
      <div className="bot-cal-columns">
        <div className="bot-cal-options">
          {eligible.map(({ row }) => <button type="button" key={row.chunkId} disabled={busy} aria-pressed={row.chunkId === selection?.chunkId}
            onClick={() => setSelection({ chunkId: row.chunkId, link: 0 })}>
            <small><BotIcon name="journal" />{row.date}{row.tracks[3] && (zh ? ' · 当前第 ' + row.tracks[3].rank + ' 位' : ' · Rank ' + row.tracks[3].rank)}</small>
            <span title={row.excerpt}>{passagePreview(row.excerpt)}</span>
          </button>)}
        </div>
        <div className="bot-cal-picked" aria-live="polite" ref={review}>
          {current && option && selection ? <>
            <h3><BotIcon name="sparkles" />{zh ? '试试这组关联' : 'Try this link'}</h3>
            <p className="bot-cal-excerpt" title={current.row.excerpt}>{passagePreview(current.row.excerpt)}</p>
            <label>{zh ? '记忆中的词 → 聊天话题' : 'Journal word → Conversation topic'}
              <select value={selection.link} disabled={busy} onChange={e => setSelection({ ...selection, link: Number(e.currentTarget.value) })}>
                {current.links.map(({ edge }, i) => <option key={i} value={i}>{edge.from} → {edge.to}</option>)}
              </select>
            </label>
            <p>{selection.link ? (zh ? '你选的这组词来自本次检索。' : 'This pair comes from the current search.') :
              option.mentioned ? (zh ? '这条日记有独有的标签，另一个词出现在你的问题里。' : 'This entry has a unique tag and the other word appears in your question.') :
              option.delta > 0 ? (zh ? '这组词在局部试算中有提升空间，实际排名需要验证。' : 'A local estimate suggests a possible gain. Check the actual ranking.') :
              (zh ? '这组词在本次测量中距离较近。请先确认它们的意思确实相关。' : 'These words measured close together. Check that their meanings are related.')}</p>
            <Review {...props} choice={{ from: option.edge.from, to: option.edge.to, query: query.trim(),
              chunkId: current.row.chunkId, sources: [{ id: current.row.id, checksum: current.row.checksum }] }} />
          </> : <div className="bot-cal-empty"><BotIcon name="constellation" />
            <p>{zh ? '选中一段记忆，就能看到这次检索中可以关联的词。' : 'Choose a passage to see the measured links.'}</p></div>}
        </div>
      </div>
    </>}
    {count > 0 && <details><summary>{zh ? '没有新关联的片段' : 'Passages without new links'} · {count}</summary>
      {rows.filter(item => !item.links.length).map(({ row }) => <p key={row.chunkId}>{row.date} · {passagePreview(row.excerpt)}
        {row.edges.some(edge => edge.existing != null) && (zh ? ' · 已有关联' : ' · Already linked')}</p>)}</details>}
  </section>;
}

export function BotMemoryCalibrationGuide(props: Props) {
  const { zh, status, query, changeQuery, run } = props;
  const [data, setData] = useState<Geometry>(), [loading, setLoading] = useState(false), [error, setError] = useState('');
  const busy = props.busy || loading;
  const words = (status.tags ?? []).filter(usableTag).slice(0, 7);
  const update = (value: string) => { changeQuery(value); setData(undefined); setError(''); };
  async function inspect() {
    if (!query.trim() || busy) return;
    setLoading(true); setData(undefined); setError('');
    try {
      const { geometry } = await run({ command: 'Geometry', query: query.trim() });
      if (!geometry || !Array.isArray(geometry.rows) || geometry.rows.some(r =>
        !Array.isArray(r.edges) || !Array.isArray(r.tracks) || typeof r.excerpt !== 'string')) throw Error();
      setData(geometry);
    } catch (reason) {
      setError(reason instanceof Error && /RF_NO_WARPED_POOL|RF_INDEX_UNSETTLED/u.test(reason.message) ?
        zh ? '可比较的记忆还不够。请等日记索引和训练完成后再试。' : 'Not enough indexed memories. Wait for indexing and training, then retry.' :
        zh ? '暂时无法核对检索结果。请重新读取状态，或从日记里选词。' : 'Search could not be verified. Reload status or pick words below.');
    } finally { setLoading(false); }
  }
  return <div className="bot-cal">
    <section className="bot-cal-start">
      <h3><BotIcon name="sparkles" />{zh ? '伙伴没想起哪件事？' : 'What did your companion miss?'}</h3>
      <p>{zh ? '用当时的问法查一次，选出你期待的记忆，再对比校准前后的结果。' :
        'Try your original question, choose the memory you expected, then compare the results.'}</p>
      <form onSubmit={e => { e.preventDefault(); void inspect(); }}>
        <BotIcon name="search" />
        <input type="search" disabled={busy} maxLength={1000} value={query} aria-label={zh ? '诊断问题' : 'Diagnostic query'}
          placeholder={zh ? '例如，我们之前是怎么设计游戏关卡的？' : 'For example, how did we design that game level?'}
          onChange={e => update(e.currentTarget.value)} />
        <button type="submit" className="is-primary" disabled={busy || !query.trim()}>{loading ?
          (zh ? '检索中…' : 'Searching…') : (zh ? '查找记忆' : 'Find memories')}</button>
      </form>
      {!!words.length && !data && <div className="bot-cal-terms"><small>{zh ? '最近的话题' : 'Recent topics'}</small>
        {words.map(tag => <button key={tag} type="button" title={tag} aria-pressed={tag === query} disabled={busy} onClick={() => update(tag)}>{tag}</button>)}
      </div>}
      {error && <p role="alert">{error}</p>}
    </section>
    {data ? <Passages {...props} data={data} back={() => setData(undefined)} /> : <DiaryTerms {...props} busy={busy} />}
  </div>;
}
