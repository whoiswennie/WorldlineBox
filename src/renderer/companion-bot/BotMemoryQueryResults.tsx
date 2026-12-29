import { useLayoutEffect, useRef, useState } from 'react';
import { BotIcon } from './BotIcon';
import { dateLabel, statuses, title, type Entry } from './bot-memory-graph-layout';
import { callResults, type MemoryResult as Result } from './bot-memory-evidence';
export { callResults } from './bot-memory-evidence';
import './bot-memory-query-results.css';

type Props = {
  step: Entry; notes: Iterable<Entry>; zh: boolean;
  openNote(note: Entry): void;
};

function Match({ text, query, expanded }: { text: string; query?: string; expanded: boolean }) {
  const terms = query?.split(/[\s,，。；;、]+/u).filter(word => word.length >= 2).slice(0, 24) ?? [];
  const word = terms.find(w => text.includes(w));
  if (!word) return text;
  const i = text.indexOf(word);
  // Keep the matching words visible even in the two-line collapsed preview.
  const left = text.slice(0, i);
  const boundary = Math.max(...['。','！','？','；','，','\n'].map(ch => left.lastIndexOf(ch)));
  const offset = expanded || i < 21 ? 0 : Math.max(i - 16, boundary + 1);
  return <>{offset > 0 && offset !== boundary + 1 && '…'}{left.slice(offset).replace(/^[\uDC00-\uDFFF]/u, '')}
    <mark>{word}</mark>{text.slice(i + word.length)}</>;
}

function ResultItem({ result, zh, step, openNote }: Pick<Props, 'zh' | 'openNote' | 'step'> & { result: Result }) {
  const { note, excerpt, rank, score } = result;
  const [expanded, expand] = useState(false);
  return <li className="bmq-item">
    <button type="button" aria-expanded={expanded} className="bmq-hit" onClick={() => expand(!expanded)}>
      <span className="bmq-byline">
        {rank && <small>{rank}</small>}
        <strong>{title(note, zh)}</strong>
        {note.date && <time dateTime={note.date}>{dateLabel(note)}</time>}
        <BotIcon name="chevron-down" />
      </span>
      <span className="bmq-snippet">
        {excerpt ? <Match text={excerpt} query={step.query} expanded={expanded} />
          : step.activity === 'catalog' ? zh ? '仅列出目录' : 'Listed only'
          : step.kind === 'write' ? zh ? '已核对写入记录' : 'Write verified'
          : zh ? '未留存本次命中片段' : 'No verified excerpt for this call'}
      </span>
    </button>
    {expanded && <div className="bmq-actions">
      {score !== undefined && <small title={String(score)}>{zh ? '检索得分 ' : 'Score '}{score.toFixed(4)}</small>}
      <button type="button" onClick={() => openNote(note)}>
        {note.noteId && !note.archived ? zh ? '打开日记' : 'Open entry' : zh ? '查看来源' : 'View source'}
        <BotIcon name="arrow" />
      </button>
    </div>}
  </li>;
}

export function BotMemoryQueryResults({ step, notes, zh, openNote }: Props) {
  const [limit, setLimit] = useState(3);
  const results = callResults(step, notes);
  const count = step.count;
  if (step.status && step.status !== 'ok') return <p className="bmq-empty">{statuses[step.status][zh ? 0 : 1]}</p>;
  if (!results.length) return <p className="bmq-empty">{count === 0 ? zh ? '这次没有命中' : 'No matches'
    : zh ? '当时的命中片段已无法核验' : 'The original results could not be verified.'}</p>;
  return <div className="bmq-results">
    {count !== undefined && results.length < count && <p className="bmq-empty">
      {zh ? '当前可见 ' + results.length + ' / ' + count + ' 条' : results.length + ' of ' + count + ' visible'}
    </p>}
    <ol>{results.slice(0, limit).map((result, i) =>
      <ResultItem key={result.note.id + '/' + i} result={result} step={step} zh={zh} openNote={openNote} />)}</ol>
    {results.length > limit && <button type="button" className="bmq-more" onClick={() => setLimit(limit + 12)}>
      {zh ? '显示更多命中（剩余 ' + (results.length - limit) + ' 条）' : 'Show more (' + (results.length - limit) + ' left)'}
      <BotIcon name="chevron-down" />
    </button>}
  </div>;
}

type ListProps = Pick<Props, 'zh' | 'openNote'> & {
  steps: Entry[]; inputs: Map<string, Set<Entry>>; timeline(id: string): void; branch?(step: Entry): void;
};

export function BotMemoryQueryList({ steps, inputs, zh, openNote, timeline, branch }: ListProps) {
  const [selected, select] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = scroller.current, row = box?.children[selected];
    if (box && row) box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top;
  }, [selected]);
  return <section className="bmq-list" aria-label={zh ? '检索与命中' : 'Queries and results'}>
    <header>
      <h3>{title(steps[0]!, zh)}</h3>
      <span>{zh ? steps.length + ' 次' : steps.length + (steps.length === 1 ? ' call' : ' calls')}</span>
      {steps.length > 1 && <button type="button" onClick={() => { select(-1); scroller.current?.scrollTo?.(0,0); }}>
        <BotIcon name="search" />{zh ? '全部检索词' : 'All queries'}
      </button>}
    </header>
    <div ref={scroller} className="bmq-scroll">
      {steps.map((step, i) => {
        const active = selected === i;
        const notes = inputs.get(step.id);
        const count = step.count ?? notes?.size;
        return <div className="bmq-call" data-current={active} key={step.id}>
          <button type="button" aria-expanded={active} className="bmq-query" onClick={() => select(active ? -1 : i)}>
            <span className="bmq-number">{step.seq ?? i + 1}</span>
            <strong>{step.queryPartial && <em>{zh ? '部分线索' : 'Partial'}</em>}
              {step.query || (zh ? '未留存可核验的检索词' : 'No verified query available')}</strong>
            {count !== undefined && <small>{zh ? count + ' 条' : count + (count === 1 ? ' hit' : ' hits')}</small>}
            <BotIcon name="chevron-down" />
          </button>
          {active && <>
            <BotMemoryQueryResults step={step} notes={notes ?? []} openNote={openNote} zh={zh} />
            <footer>
              {branch && !!notes?.size && <button type="button" onClick={() => branch(step)}>
                <BotIcon name="memory-tree" />{zh ? '在系谱中展开' : 'Show branch'}
              </button>}
              <button type="button" onClick={() => timeline(step.id)}><BotIcon name="history" />{zh ? '定位到时间线' : 'View in timeline'}</button>
            </footer>
          </>}
        </div>;
      })}
    </div>
  </section>;
}
