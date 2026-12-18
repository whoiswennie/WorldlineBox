import { useEffect, useId, useRef, useState } from 'react';
import type { BotChatTurn, BotCompanion } from '../../shared/companion-bot';
import { botReplyProgressLabel } from '../../shared/companion-bot-progress';
import { PortaledPopover } from '../PortaledPopover';
import { BotPersonLabel } from './BotCompanionSource';
import { BotAvatar } from './BotAvatar';
import { BotIcon } from './BotIcon';
import './bot-turn-queue.css';

export function BotTurnList({ turns, companions, roomName, zh, inChat, onLocate }: {
  turns: readonly BotChatTurn[]; companions: readonly BotCompanion[]; roomName: string; zh: boolean; inChat?: boolean;
  onLocate(turn: BotChatTurn): void;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null), close = useRef<HTMLButtonElement>(null);
  const id = useId();
  const people = new Map(companions.map(person => [person.id, person]));
  const speakers = [...new Set(turns.map(turn => turn.companionId))];
  const title = zh ? '发言队列' : 'Speaking queue';
  const needsAnswer = turns.find(turn => turn.progress?.phase === 'waiting-answer');
  const queueLabel = zh ? `${roomName} · ${title} · ${speakers.length} 人` : `${roomName} · ${title} · ${speakers.length} participants`;
  const label = needsAnswer ? queueLabel + (zh ? ' · 等待你回复' : ' · Needs your reply') : queueLabel;
  useEffect(() => {
    if (!open) return;
    close.current?.focus({ preventScroll: true });
    const outside = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && !anchor.current?.contains(target) && !document.getElementById(id)?.contains(target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); setOpen(false); anchor.current?.focus({ preventScroll:true }); }
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [id, open]);

  // Consecutive turns for one instruction share a caption. A later instruction
  // from the same sender keeps its own place in the speaking order.
  const groups: BotChatTurn[][] = [];
  if (open) for (const turn of turns) {
    const last = groups.at(-1);
    if (last?.[0]?.sourceId === turn.sourceId) last.push(turn);
    else groups.push([turn]);
  }
  const queued = turns.filter(turn => turn.state === 'queued').length;
  let waiting = 0;
  return <>
    <button ref={anchor} type="button" className={`bot-turn-trigger ${inChat ? 'in-chat' : 'in-row'}`}
      aria-label={label} title={label} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => {
        setOpen(!open);
        const target = needsAnswer ?? turns[0];
        if (!inChat && !open && target) onLocate(target);
      }}>
      {inChat && <span>{title}</span>}
      <span className="bot-turn-faces">{(inChat ? turns.slice(0,7) : needsAnswer ? [needsAnswer] : turns.slice(0,1)).map(turn =>
        <span key={turn.replyId} data-state={turn.state} data-needs-answer={turn.progress?.phase === 'waiting-answer' || undefined} title={people.get(turn.companionId)?.name}><BotAvatar companion={people.get(turn.companionId)} name={turn.companionId} /></span>)}</span>
      <b>{inChat ? (zh ? `${speakers.length} 人` : speakers.length) : speakers.length}</b>{inChat && <BotIcon name="chevron-down" />}
    </button>
    {open && <PortaledPopover anchorRef={anchor} id={id} labelledBy={id+'-title'} className="bot-turn-popover">
      <div className="bot-turn-heading"><div><strong id={id+'-title'}>{roomName}</strong>
        <small>{zh ? `${turns.length-queued} 人次执行中 · ${queued} 人次排队` : `${turns.length-queued} running · ${queued} queued`}</small></div>
        <button type="button" ref={close} aria-label={zh ? '关闭发言队列' : 'Close speaking queue'} onClick={() => {setOpen(false); anchor.current?.focus({ preventScroll:true });}}><BotIcon name="close"/></button>
      </div>
      {groups.map(group => <section className="bot-turn-batch" key={group[0]!.replyId}>
        {group[0]!.preview && <p title={group[0]!.preview}>{group[0]!.preview}</p>}
        <ol>{group.map(turn => {
          const person = people.get(turn.companionId), name = person?.name ?? turn.companionId;
          const running = turn.state === 'running', position = running ? undefined : ++waiting;
          const phase = turn.progress ? botReplyProgressLabel(turn.state, turn.progress, zh ? 'zh-CN' : 'en') : zh ? '正在回复' : 'Replying';
          const step = turn.progress?.step;
          const detail = running ? [step == null ? '' : zh ? `第 ${step} 步` : `Step ${step}`, phase].filter(Boolean).join(' · ')
            : zh ? `排队第 ${position} 位` : `Queued · ${position}`;
          return <li key={turn.replyId}><button type="button" data-state={turn.state} title={`${name} · ${detail}`}
            onClick={() => { setOpen(false); anchor.current?.focus({ preventScroll:true }); onLocate(turn); }}>
            <span className="bot-turn-portrait"><BotAvatar companion={person} name={name}/><i aria-hidden="true">{position}</i></span>
            <span className="bot-turn-person"><BotPersonLabel person={person} fallback={name} /></span><small>{detail}</small>
          </button></li>;
        })}</ol>
      </section>)}
    </PortaledPopover>}
  </>;
}
