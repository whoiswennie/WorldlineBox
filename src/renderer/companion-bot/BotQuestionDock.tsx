import { useEffect, useId, useRef, useState } from 'react';
import type { BotCompanion, BotPendingQuestion, BotResponse } from '../../shared/companion-bot';
import { PortaledPopover } from '../PortaledPopover';
import { BrowserMarkdown } from '../browser/BrowserMarkdown';
import { BotAvatar } from './BotAvatar';
import { BotIcon } from './BotIcon';
import './bot-questions.css';

type Locale = 'zh-CN' | 'en';
type Answer = { room: string; text: string; sending?: boolean; sent?: boolean; error?: string };

function useAnswers(locale: Locale) {
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const pending = useRef(new Set<string>());
  const update = (key: string, room: string, patch: Partial<Answer>) =>
    setAnswers(current => ({ ...current, [key]: { text:'', ...current[key], room, ...patch } }));
  const submit = async (key: string, room: string, send: (text: string) => Promise<BotResponse>) => {
    const answer = answers[key], text = answer?.text.trim();
    if (!text || answer?.sent || pending.current.has(key)) return;
    pending.current.add(key);
    update(key, room, {sending:true, error:undefined});
    const failure = locale === 'zh-CN' ? '回复未送达，请重试。' : 'Reply was not delivered. Try again.';
    try {
      const result = await send(text);
      update(key, room, result.ok ? {sent:true, sending:false, text:''} : {error:result.error || failure, sending:false});
    } catch { update(key, room, {error:failure, sending:false}); }
    finally { pending.current.delete(key); }
  };
  return {answers, setAnswers, update, submit};
}

type Question = Pick<BotPendingQuestion, 'id' | 'text'>;
type AnswerProps = { question: Question; locale: Locale; name?: string; companion?: BotCompanion; onOpenUrl?(url: string): void };
function AnswerForm({ question, locale, name, companion, onOpenUrl, value, onText, onSend, focus, disabled, titleId, onClose }: AnswerProps & {
  value?: Answer; onText(text: string): void; onSend(): void; focus?: boolean; disabled?: boolean; titleId?: string; onClose?(): void;
}) {
  const zh = locale === 'zh-CN', field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (focus) field.current?.focus({preventScroll:true}); }, [focus, question.id]);
  const label = name ? (zh ? '回复' + name : 'Reply to ' + name) : (zh ? '回复伙伴' : 'Reply to companion');
  return <form className="bot-execution-question" aria-label={label} onSubmit={event => { event.preventDefault(); onSend(); }}>
    <div className="bot-question-author"><BotAvatar companion={companion} name={name}/>
      <div id={titleId}><strong>{name || (zh ? '伙伴' : 'Companion')}</strong><small>{zh ? '请你补充信息' : 'Asks for your input'}</small></div>
      {onClose && <button type="button" aria-label={zh ? '收起问题' : 'Close question'} onClick={onClose}><BotIcon name="close"/></button>}
    </div>
    <div className="bot-question-text"><BrowserMarkdown text={question.text} locale={locale} open={onOpenUrl ?? (()=>undefined)} /></div>
    {value?.sent ? <p role="status">{zh ? '已回复，等待会话继续…' : 'Reply sent. Waiting for the session to continue…'}</p> : <>
      <textarea ref={field} aria-label={label} placeholder={label + '…'} value={value?.text ?? ''} rows={2} maxLength={12000}
        disabled={disabled || value?.sending} onChange={event => onText(event.target.value)}/>
      {value?.error && <p role="alert">{value.error}</p>}
      <button type="submit" disabled={disabled || !value?.text.trim() || value.sending}>
        {value?.sending ? (zh ? '正在回复…' : 'Sending…') : (zh ? '回复并继续' : 'Reply and continue')}
      </button>
    </>}
  </form>;
}

export function InlineQuestion(props: AnswerProps & {onAnswer?(id: string, text: string): Promise<BotResponse>}) {
  const {answers, update, submit} = useAnswers(props.locale), id = props.question.id;
  return <AnswerForm {...props} value={answers[id]} disabled={!props.onAnswer} onText={text=>update(id, '', {text})}
    onSend={()=>{ if (props.onAnswer) void submit(id, '', text=>props.onAnswer!(id, text)); }}/>;
}

export function BotQuestionDock({room, authoritative, questions, companions, locale, selected, onSelect, onAnswer, onOpenUrl, inChat, atLatest}: {
  inChat?: ReadonlySet<string>; atLatest?: boolean;
  room: string; authoritative: boolean; questions: readonly BotPendingQuestion[]; companions: readonly BotCompanion[]; locale: Locale;
  selected?: string; onSelect(id?: string): void; onAnswer(question: BotPendingQuestion, text: string): Promise<BotResponse>;
  onOpenUrl?(url: string): void;
}) {
  const zh = locale === 'zh-CN', id = useId(), bar = useRef<HTMLDivElement>(null);
  const {answers, setAnswers, update, submit} = useAnswers(locale);
  const active = questions.find(q => q.id === selected && !answers[q.id]?.sent);
  const activeId = active?.id;
  const docked = !!activeId && inChat?.has(activeId);
  const waiting = questions.filter(q => !answers[q.id]?.sent);
  const person = (q: BotPendingQuestion) => companions.find(p => p.id === q.companionId);
  useEffect(() => {
    if (!authoritative) return;
    setAnswers(current => {
      const expired = Object.keys(current).filter(key => current[key]?.room === room && !questions.some(q=>q.id === key));
      if (!expired.length) return current;
      const next = {...current};
      for (const key of expired) delete next[key];
      return next;
    });
  }, [questions, room, setAnswers, authoritative]);
  useEffect(() => {
    if (!activeId) return;
    const dismiss = (event: Event) => {
      const node = event.target;
      if (node instanceof Node && !bar.current?.contains(node) && !document.getElementById(id)?.contains(node)) onSelect();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      bar.current?.querySelector<HTMLButtonElement>('button[aria-expanded=true]')?.focus({preventScroll:true});
      onSelect();
    };
    if (!docked) document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', dismiss, true); document.removeEventListener('keydown', escape); };
  }, [activeId, id, onSelect, docked]);
  if (!waiting.length) return null;
  const form = active && <AnswerForm key={active.id} question={active} locale={locale} name={person(active)?.name ?? active.companionId}
    companion={person(active)} focus titleId={id+'-title'} onClose={()=>{
      bar.current?.querySelector<HTMLButtonElement>('button[aria-expanded=true]')?.focus({preventScroll:true});
      onSelect();
    }}
    value={answers[active.id]} onOpenUrl={onOpenUrl} onText={text=>update(active.id, room, {text})}
    onSend={()=>void submit(active.id, room, text=>onAnswer(active, text))}/>;
  if (docked) return <div id={id} className="bot-question-reply" ref={bar}>{form}</div>;
  if (!active && atLatest && waiting.length === 1 && inChat?.has(waiting[0]!.id)) return null;
  return <div className="bot-question-dock" ref={bar}>
    <strong role="status">{zh ? '待回复' : 'Needs input'} · {waiting.length}</strong>
    <div className="bot-question-people">{waiting.map((q, index) => {
      const companion = person(q), name = companion?.name ?? q.companionId;
      const label = name + ' · ' + q.text.slice(0, 100).trim();
      return <button type="button" key={q.id} aria-label={label} title={label} aria-haspopup="dialog"
        aria-expanded={active?.id === q.id} aria-controls={active?.id === q.id ? id : undefined}
        onClick={()=>onSelect(active?.id === q.id ? undefined : q.id)}>
        <BotAvatar companion={companion} name={name}/><span>{name}</span>
        {waiting.some(other=>other.id !== q.id && other.companionId === q.companionId) && <small>#{index+1}</small>}
      </button>;
    })}</div>
    {active && <PortaledPopover key={active.id} anchorRef={bar} id={id} labelledBy={id+'-title'} className="bot-question-popover">
      {form}
    </PortaledPopover>}
  </div>;
}
