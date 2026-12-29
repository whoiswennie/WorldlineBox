import { useEffect, useRef, useState } from 'react';
import type { BotRequest } from '../../shared/companion-bot';
import { BotIcon } from './BotIcon';

export type TurnMemoryScope = Extract<BotRequest, {type:'message.send'}>['memoryScope'];

/** A single outgoing chat message owns this choice. A failed delivery keeps it. */
export function BotTurnMemoryScope({ value, onChange, disabled, zh }: {
  value:TurnMemoryScope; onChange(scope:TurnMemoryScope):void; disabled:boolean; zh:boolean;
}) {
  const button = useRef<HTMLButtonElement>(null), popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(''), [to, setTo] = useState('');
  useEffect(() => {
    if (!open) return;
    const doc = button.current!.ownerDocument;
    const dismiss = (event:PointerEvent) => {
      if (!event.composedPath().includes(popup.current!) && !event.composedPath().includes(button.current!)) setOpen(false);
    };
    const escape = (event:KeyboardEvent) => {
      if (event.key === 'Escape') { event.stopPropagation(); setOpen(false); button.current?.focus(); }
    };
    doc.addEventListener('pointerdown',dismiss,true);
    doc.addEventListener('keydown',escape,true);
    return () => { doc.removeEventListener('pointerdown',dismiss,true); doc.removeEventListener('keydown',escape,true); };
  }, [open]);
  const choose = (scope:TurnMemoryScope) => {
    if (disabled) return;
    onChange(scope);
    setOpen(false);
    button.current?.focus();
  };
  const label = zh ? '本轮记忆' : 'Turn memory';
  const error = from && to && from > to;
  return <>
    <button type="button" className="bot-turn-scope-trigger" data-restricted={!!value} ref={button} disabled={disabled}
      title={label} aria-expanded={open} aria-haspopup="dialog" onClick={() => {
        if (!open) { setFrom(value?.mode==='range'?value.fromDate:''); setTo(value?.mode==='range'?value.toDate:''); }
        setOpen(!open);
      }}>
      <BotIcon name={value?.mode === 'off' ? 'lock' : 'memory'} />
      <span>{value?.mode === 'off' ? zh ? '本轮不读记忆' : 'Memory off this turn' : value?.mode === 'range'
        ? value.fromDate + (value.fromDate === value.toDate ? '' : ' – ' + value.toDate) : label}</span><BotIcon name="chevron-down" />
    </button>
    {open && <div className="bot-turn-scope" role="dialog" aria-label={label} ref={popup}>
      <strong>{zh ? '下一条消息可以查阅什么？' : 'What can the next message recall?'}</strong>
      <p>{zh ? '仅对下一条消息生效。当前话题中已有的对话仍会保留。' : 'Applies to one message. Existing conversation in the current topic is retained.'}</p>
      <div>
        <button type="button" aria-pressed={!value} disabled={disabled} onClick={() => choose(undefined)}>{zh ? '自动回忆' : 'Automatic'}</button>
        <button type="button" aria-pressed={value?.mode === 'off'} disabled={disabled} onClick={() => choose({mode:'off'})}>{zh ? '不读长期记忆' : 'No long-term recall'}</button>
      </div>
      <strong>{zh ? '仅查指定日期的日记' : 'Only use entries from these dates'}</strong>
      <div>
        <input aria-label={zh?'起始日期':'Start date'} type="date" required value={from} disabled={disabled}
          onChange={event => { const day = event.target.value; setFrom(day); if (!to || to === from) setTo(day); }} />
        <span>–</span>
        <input aria-label={zh?'结束日期':'End date'} type="date" required min={from} value={to} disabled={disabled} onChange={event => setTo(event.target.value)} />
        <button type="button" disabled={disabled || !from || !to || !!error} onClick={() => choose({mode:'range',fromDate:from,toDate:to})}>{zh?'应用':'Apply'}</button>
      </div>
      {error && <p role="alert">{zh ? '结束日期不能早于起始日期。' : 'End date cannot precede start date.'}</p>}
    </div>}
  </>;
}
