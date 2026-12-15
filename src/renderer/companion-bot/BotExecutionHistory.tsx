import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createShellPortal } from '../ui/ShellStyleScope';
import { DialogShell } from '../ui/patterns/dialog';
import { useDialogFocusTrap } from '../use-dialog-focus-trap';
import { BotIcon } from './BotIcon';
import type { TraceFilter, TraceItem, TraceLocale } from '../../shared/companion-execution-history';

export interface TraceSelection { filter: TraceFilter; id?: string }

export function BotExecutionHistory({ items, locale, running, initial, close }: {
  items: TraceItem[]; locale: TraceLocale; running: boolean; initial: TraceSelection; close(): void;
}) {
  const zh = locale === 'zh-CN', id = useId();
  const [filter, setFilter] = useState(initial.filter);
  const [query, setQuery] = useState('');
  const [pinned, setPinned] = useState(initial.id);
  const list = useRef<HTMLDivElement>(null);
  const keyword = query.trim().toLowerCase();
  const matching = items.filter(item => {
    if (filter === 'issues' && !item.failed) return false;
    if (filter === 'actions' && (item.thinking || item.step.type === 'status' && !item.failed)) return false;
    return !keyword || [item.title, item.detail, item.at, item.step.toolName, item.status].some(value => value?.toLowerCase().includes(keyword));
  });
  const selected = matching.find(item => item.step.id === pinned) ?? matching.at(-1);
  const tabs: Array<[TraceFilter, string]> = [
    ['actions', zh ? '操作' : 'Actions'], ['issues', zh ? '异常' : 'Issues'], ['all', zh ? '全部' : 'All'],
  ];
  useDialogFocusTrap(true, id);
  useLayoutEffect(() => {
    const container = list.current, active = container?.querySelector<HTMLElement>('[aria-pressed=true]');
    if (!container || !active) return;
    const align = () => {
      const row = active.getBoundingClientRect(), box = container.getBoundingClientRect();
      if (row.top < box.top) container.scrollTop += row.top - box.top;
      else if (row.bottom > box.bottom) container.scrollTop += row.bottom - box.bottom;
    };
    align();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(align);
    observer.observe(container);
    return () => observer.disconnect();
  }, [selected?.step.id, filter, keyword]);
  const label = zh ? '搜索操作、工具或时间' : 'Search actions, tools or time';
  return createShellPortal(<div className="dialog-backdrop bot-trace-backdrop">
    <DialogShell className="bot-trace-dialog" dialogId={id} title={zh ? '执行记录' : 'Execution history'}
      onRequestClose={close} headerActions={<button type="button" className="bot-trace-close" onClick={close}
        aria-label={zh ? '关闭' : 'Close'}><BotIcon name="close" /></button>}>
      <div className="bot-trace-index">
        <label><BotIcon name="search" /><input type="search" data-dialog-initial-focus="true" value={query}
          aria-label={label} placeholder={label} onChange={e => { setQuery(e.target.value); setPinned(undefined); }} /></label>
        <div className="bot-trace-tabs" role="group" aria-label={zh ? '筛选记录' : 'Filter records'}>
          {tabs.map(([value, name]) => <button key={value} type="button" aria-pressed={value === filter}
            onClick={() => { setFilter(value); setPinned(undefined); }}>{name}</button>)}
        </div>
        <div className="bot-trace-list" ref={list}>
          {matching.map(item => <button key={item.step.id} type="button" data-error={item.failed}
            aria-pressed={selected === item} onClick={() => setPinned(item.step.id)}>
            <span>{item.failed && <BotIcon name="info" />}{item.title}</span>
            <time dateTime={item.step.at}>{item.at}</time>
            {item.detail && <small>{item.detail}</small>}
          </button>)}
          {!matching.length && <p>{filter === 'issues' && !keyword ? zh ? '没有异常记录' : 'No issues' : zh ? '没有匹配的记录' : 'No matching records'}</p>}
        </div>
      </div>
      {selected && <div className="bot-trace-inspector" key={selected.step.id} tabIndex={0}>
        <div className="bot-trace-meta">
          <time dateTime={selected.step.at}>{selected.at}</time>
          {selected.child && <span>{zh ? '子会话' : 'Subagent'}</span>}
          <span data-error={selected.failed}>{selected.status}</span>
          {running && pinned && <button type="button" onClick={() => { setQuery(''); setFilter('all'); setPinned(undefined); }}>
            {zh ? '回到实时' : 'Follow live'}</button>}
        </div>
        <h3>{selected.title}</h3>
        {selected.tool && selected.detail && <p>{selected.detail}</p>}
        {selected.step.text && <>
          {selected.tool && <h4>{zh ? '输入参数' : 'Input'} <code>{selected.step.toolName}</code></h4>}
          <pre>{selected.tool ? formattedPayload(selected.step.text) : selected.step.text}</pre>
        </>}
        {selected.step.output && <><h4>{zh ? '工具结果' : 'Result'}</h4><pre>{formattedPayload(selected.step.output)}</pre></>}
      </div>}
    </DialogShell>
  </div>, document.body);
}

function formattedPayload(text: string) {
  if (!/^\s*(?:\[|\{)/.test(text)) return text;
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
}
