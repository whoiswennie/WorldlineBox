import { useId, useState } from 'react';
import { riverTag, type RiverFixInput, type RiverFixReport, type RiverGeometryRow } from '../../shared/companion-river-fix';
import { estimate } from './bot-memory-calibration';
import './bot-memory-geometry.css';

type Geometry = NonNullable<RiverFixReport['geometry']>;
const fmt = (n?: number) => Number.isFinite(n) ? n!.toFixed(4) : '—';

function LinkPreview({ zh, g, row, onDraft }: { zh: boolean; g: Geometry; row: RiverGeometryRow; onDraft: (text: string) => void }) {
  const [index, pick] = useState(0), [weight, setWeight] = useState(1);
  const edge = row.edges[index];
  const preview = edge && estimate(g, row, edge, weight);
  return <div className="bot-geo-preview">
    <p>{row.date} · #{row.chunkId}{'\u2003'}{row.excerpt}</p>
    <div>{zh ? '查询得分' : 'Query score'}{'\u2003'}{fmt(row.queryScore)} → {fmt(row.transported)}{'\u2003'}
      {zh ? '属门' : 'Genus gate'} {fmt(row.genusGate)}{'\u2003'}{zh ? '种差' : 'Differentia'} {fmt(row.differentia)}</div>
    {!edge ? <p>{zh ? '当前片段缺少可测量的独有标签和目标组合。' : 'No measured unique tag and target pair for this passage.'}</p> : <>
      <label>{zh ? '标签关系与向量距离' : 'Link and vector distance'}
        <select value={index} onChange={e => pick(Number(e.currentTarget.value))}>
          {row.edges.map((e, i) => <option key={i} value={i}>{e.from} → {e.to}{'\u2003'}{fmt(e.distance)}
            {e.existing != null ? (zh ? ' · 已发布' : ' · active') : ''}</option>)}
        </select>
      </label>
      {edge.existing != null ? <p>{zh ? '已发布同向关系，权重' : 'Existing link weight'} {fmt(edge.existing)}</p> : <>
        <label>{zh ? '单向残差传递权重' : 'One-way residual weight'}{'\u2003'}{weight.toFixed(2)}
          <input type="range" min={0} max={2} step={.05} value={weight} onChange={e => setWeight(e.currentTarget.valueAsNumber)} />
        </label>
        {preview ? <>
          {preview.axes.map((a, i) => <p key={i}>{zh ? '父轴' : 'Axis'} {i + 1}{'\u2003'}{zh ? '原始' : 'Raw'} {fmt(a.raw)}{'\u2003'}
            {zh ? '端点' : 'Endpoint'} {fmt(a.endpoint)}{'\u2003'}{zh ? '在线' : 'Live'} {fmt(a.live)} → {fmt(a.result)}</p>)}
          <strong>{zh ? '试算属门' : 'Estimated gate'} {fmt(preview.gate)}{'\u2003'}{zh ? 'Δ 查询混合项' : 'Δ query mix'} {fmt(preview.delta)}</strong>
          <p>{zh ? '仅估算单条关系，不含场共振、最终得分和排名。' : 'Single link estimate excludes field resonance, final scores and rank.'}</p>
        </> : <p>{zh ? '父轴或种差读数不足，暂不估算。可用候选验证实际效果。' : 'Insufficient readings for a preview. Validate the candidate to see the measured effect.'}</p>}
        <div><button type="button" onClick={() => onDraft('Link: ' + edge.from + ' → ' + edge.to + ' [' + weight.toFixed(2) + ']')}>
          {zh ? '用这条关系起草' : 'Draft this link'}</button></div>
      </>}
    </>}
  </div>;
}

export function BotMemoryGeometry({ zh, tags, run, onDraft, initialQuery }: {
  initialQuery?: string;
  zh: boolean; tags: string[]; run: (input: RiverFixInput) => Promise<RiverFixReport>; onDraft: (text: string, query?: string) => void;
}) {
  const [query, setQuery] = useState(initialQuery?.slice(0, 1000) ?? ''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [data, setData] = useState<Geometry>(), [index, select] = useState(0);
  const [from, setFrom] = useState(''), [to, setTo] = useState(''), list = useId();
  const valid = [from, to].every(t => !t.trim() || riverTag.safeParse(t).success);
  async function inspect() {
    if (!query.trim() || busy || !valid) return;
    setBusy(true); setError(''); setData(undefined);
    try {
      const { geometry } = await run({ command: 'Geometry', query: query.trim(),
        ...(from.trim() && { fromTag: from.trim() }), ...(to.trim() && { toTag: to.trim() }) });
      if (!geometry || !Array.isArray(geometry.rows)) throw Error();
      select(Math.max(0, geometry.rows.findIndex(r => r.edges.length)));
      setData(geometry);
    } catch (error) {
      setError(error instanceof Error && /RF_NO_WARPED_POOL|RF_INDEX_UNSETTLED/u.test(error.message)
        ? zh ? '双曲索引暂时没有足够的候选。新日记入库后，请等待自动训练完成，再试一次。' : 'Not enough indexed candidates. Wait for automatic training after new entries, then retry.'
        : zh ? '无法验证本次分析。请检查索引与当前会话后重试。' : 'Analysis unavailable. Check the index and active chat, then retry.');
    }
    finally { setBusy(false); }
  }
  const lanes = zh ? ['向量基线', 'V3/4', '双曲 ANN', 'RiverMemo'] : ['Vector', 'V3/4', 'Hyp. ANN', 'RiverMemo'];
  const selected = data?.rows[index];
  return <section className="bot-geo" aria-busy={busy}>
    <h3>{zh ? '检索几何与排名对照' : 'Geometry and rank comparison'}</h3>
    <div className="bot-geo-input">
      <input aria-label={zh ? '诊断问题' : 'Diagnostic query'} value={query} disabled={busy} maxLength={1000}
        placeholder={tags.length ? (zh ? '试查一个与「' + tags[0] + '」有关的问题' : 'Ask about ' + tags[0]) : (zh ? '输入原问题' : 'Original query')}
        onChange={e => { setData(undefined); setQuery(e.currentTarget.value); }}
        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void inspect(); } }} />
      <button type="button" disabled={busy || !query.trim() || !valid} onClick={() => void inspect()}>
        {busy ? (zh ? '分析中…' : 'Analyzing…') : (zh ? '分析排名' : 'Compare ranks')}</button>
    </div>
    <details>
      <summary>{zh ? '精确筛选关系' : 'Filter measured links'}{(from || to) && ' · ' + (from || '…') + ' → ' + (to || '…')}</summary>
      <p>{zh ? '按完整标签名在抽样前筛选。留空可查看全部候选的测量概况。' : 'Use exact tag names before sampling. Clear both to see the full overview.'}</p>
      <datalist id={list}>{tags.map(t => <option key={t}>{t}</option>)}</datalist>
      <div className="bot-geo-filters">
        <label>{zh ? '筛选源标签' : 'Filter source tag'}<input list={list} maxLength={128} disabled={busy} value={from}
          onChange={e => { setFrom(e.currentTarget.value); setData(undefined); }} /></label>
        <label>{zh ? '筛选目标标签' : 'Filter target tag'}<input list={list} maxLength={128} disabled={busy} value={to}
          onChange={e => { setTo(e.currentTarget.value); setData(undefined); }} /></label>
      </div>
      {!valid && <p role="alert">{zh ? '每栏只填一个标签名。' : 'Enter one tag name per field.'}</p>}
    </details>
    {error && <p role="alert">{error}</p>}
    {data && <>
      <p>{data.algorithm} · {data.rows.length} {zh ? '个候选片段' : 'passages'} · {data.pairs} {zh ? '对可测关系。' : 'measured pairs.'}
        {data.sampled && (zh ? ' 按距离抽样展示。' : ' Sampled by distance.')}
        {zh ? ' 选择片段查看分数。横条越长，排名越靠前。空位表示该路未返回名次。' : ' Select a row for scores. Longer bars mean higher ranks. Dashes indicate missing ranks.'}</p>
      {data.unavailable && <p role="status">{zh ? '本次无法取得标签测量。' : 'Link measurements unavailable.'} {data.unavailable}</p>}
      {selected && <>
        <div className="bot-geo-grid">
          <div className="bot-geo-row"><span>{zh ? '候选片段' : 'Passage'}</span>{lanes.map(l => <span key={l}>{l}</span>)}</div>
          {data.rows.map((r, i) => <button key={r.chunkId} type="button" className="bot-geo-row" aria-pressed={index === i} onClick={() => select(i)}>
            <span title={r.excerpt}>{r.edges.length ? '↗ ' : ''}{r.excerpt}</span>
            {r.tracks.map((t, j) => <span key={j} title={lanes[j] + ' ' + fmt(t?.score)}>
              {t ? <><i style={{ width: Math.max(4, 100 - (t.rank - 1) * 10) + '%' }} />#{t.rank}</> : '—'}</span>)}
          </button>)}
        </div>
        <div className="bot-geo-scores">{selected.tracks.map((t, i) => <span key={i}>{lanes[i]}{'\u2003'}{fmt(t?.score)}</span>)}</div>
        <LinkPreview key={selected.chunkId} g={data} row={selected} zh={zh} onDraft={text => onDraft(text, query.trim())} />
      </>}
    </>}
  </section>;
}
