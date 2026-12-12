import { useEffect, useRef, useState } from 'react';
import type { BotPresenceObservation, BotPresenceObservationFilter, BotPresenceObservationPage, WorldlineBoxBotApi } from '../../shared/companion-bot';
import type { BotMemoryFullNote } from '../../shared/companion-bot-memory';
import { BotIcon } from './BotIcon';

type Channel = NonNullable<BotPresenceObservation['conversationKind']>;
const channels = {
  direct: ['私聊', 'Direct chat', 'chat'],
  peer: ['伙伴私聊', 'Between companions', 'quote'],
  group: ['群聊', 'Group chat', 'users'],
  schedule: ['日程', 'Schedule', 'calendar'],
} as const;

export function ExperienceLabel({row,zh}: {row:BotPresenceObservation;zh:boolean}) {
  const channel = row.conversationKind && channels[row.conversationKind];
  const title = row.journalKind === 'conversation' ? zh ? '日常手记' : 'Experience journal'
    : row.journalKind === 'active' ? zh ? '主动日记' : 'Personal diary'
    : row.journalKind === 'day' ? zh ? '一日回顾' : 'Daily review' : zh ? '陪伴手记' : 'Companion journal';
  const status = row.scheduleStatus;
  return <>
    <BotIcon name={row.kind==='journal'?'journal':channel?.[2] ?? 'chat'} />
    <strong>{row.kind==='journal' ? title : channel?.[zh ? 0 : 1] ?? (zh ? '聊天' : 'Chat')}</strong>
    {row.conversationKind!=='direct' && row.conversationTitle &&
      <span className="exp-room" title={row.conversationTitle}>{row.conversationTitle}</span>}
    {row.sender && !status && <b>{row.sender}</b>}
    {status && <small data-outcome={status}>{status==='done' ? zh?'已完成':'Completed'
      : status==='cancelled' ? zh?'已取消':'Cancelled' : zh?'执行失败':'Failed'}</small>}
    {row.kind==='journal' && <small>{zh?'已写入日记':'Indexed'}</small>}
    {!!row.attachmentCount && <small>{zh ? `${row.attachmentCount} 个附件` : `${row.attachmentCount} attachments`}</small>}
  </>;
}

export function ExperienceText({text,zh}: {text:string;zh:boolean}) {
  const [expanded,setExpanded] = useState(false);
  const short = text.length > 240 || /(?:.*\n){5}/u.test(text.slice(0,240));
  if (!short) return <p>{text}</p>;
  const sample = text.slice(0,240).split('\n').slice(0,5).join('\n').trimEnd().replace(/[\uD800-\uDBFF]$/u,'');
  return <><p>{expanded ? text : sample+'…'}</p>
    <button className="exp-read" type="button" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
      {expanded ? zh?'收起':'Collapse' : zh?'展开消息':'Show message'}</button></>;
}

// Keep note bodies out of the calendar and paginated stream. Opening a note
// checks the current VCP revision using this note's own conversation.
export function ExperienceNote({api, row, companionId, conversationId, zh}:{
  api:WorldlineBoxBotApi; row:BotPresenceObservation; companionId:string; conversationId:string; zh:boolean;
}) {
  const [open,setOpen] = useState(false);
  const [body,setBody] = useState<string>();
  const { noteId:id, conversationId:sourceConversationId } = row;
  useEffect(()=>{
    if (!open || !id || !sourceConversationId) return;
    let current=true;
    const fail=()=>{ if (current) setBody(zh?'这篇记录已撤回或暂时无法读取。':'This note is no longer available.'); };
    void api.request({ type:'memory.note',companionId,conversationId,sourceConversationId,id }).then(result=>{
      const note = result.memory as BotMemoryFullNote|undefined;
      if (!current) return;
      if (!result.ok || note?.id!==id || note.conversationId!==sourceConversationId || typeof note.content!=='string' || !/^[a-f0-9]{32}$/u.test(note.checksum)) fail();
      else setBody(note.content);
    }).catch(fail);
    return ()=>{current=false;};
  },[api,id,open,conversationId,sourceConversationId,companionId,zh]);
  if (!id || !sourceConversationId) return null;
  return <>
    <button className="exp-read" type="button" aria-expanded={open} onClick={()=>{ setBody(undefined);setOpen(!open); }}>
      {zh ? (open?'收起':'查看')+(row.journalKind==='day'?'回顾':row.journalKind==='active'?'日记':'手记') : open?'Collapse entry':'Read entry'}
    </button>
    {open && <p aria-busy={body===undefined}>{body ?? (zh?'正在读取…':'Loading…')}</p>}
  </>;
}

type Detail = 'transcripts' | 'journals';
export function ExperienceTools({zh,view,totals,filter,channel,batch,apply,show}: {
  zh:boolean; view:Detail|'observations'; totals?:BotPresenceObservationPage['totals'];
  filter?:BotPresenceObservationFilter; channel?:Channel; batch:string;
  apply(filter?:BotPresenceObservationFilter,channel?:Channel):void;
  show(view:Detail|'observations'):void;
}) {
  const [open,setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const more = zh ? '更多' : 'More';
  const counts = { direct:totals?.directMessages, peer:totals?.peerMessages, group:totals?.groupMessages, schedule:totals?.scheduleEvents };
  const pick = (value:Detail) => { setOpen(false); show(value); };
  if (view!=='observations') return <button type="button" className="exp-back" onClick={()=>show('observations')}>
    <BotIcon name="chevron-left" />{zh?'返回时间线':'Back to timeline'}</button>;
  return <div className="exp-tools">
    <select aria-label={zh?'按来源筛选':'Filter by source'} value={channel || filter || ''}
      onChange={event=>{
        const value=event.target.value;
        if (Object.hasOwn(channels,value)) apply('message',value as Channel);
        else apply(value ? value as BotPresenceObservationFilter : undefined);
      }}>
      <option value="">{zh?'全部来源':'All sources'}</option>
      {batch ? <option value="message">{zh?'聊天':'Chat'} · {totals?.messages ?? 0}</option> :
        (Object.keys(channels) as Channel[]).map(name=><option key={name} value={name}>{channels[name][zh?0:1]} · {counts[name] ?? 0}</option>)}
      <option value="visual">{zh?'画面':'Frames'} · {(totals?.screens ?? 0)+(totals?.motion ?? 0)}</option>
      <option value="clip">{zh?'录像':'Recordings'} · {totals?.clips ?? 0}</option>
      <option value="audio">{zh?'音轨转写':'Audio'} · {totals?.utterances ?? 0}</option>
      {!batch && <option value="journal">{zh?'日记与回顾':'Journal entries'} · {totals?.journals ?? 0}</option>}
    </select>
    <div className="exp-more" onBlur={e=>{if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);}}
      onKeyDown={e=>{if (open && e.key==='Escape') {e.stopPropagation();e.preventDefault();setOpen(false);toggle.current?.focus();}}}>
      <button type="button" ref={toggle} title={more} aria-label={more} aria-expanded={open} onClick={()=>setOpen(!open)}><BotIcon name="more" /></button>
      {open && <div className="exp-actions">
        <button type="button" onClick={()=>pick('journals')}><BotIcon name="journal" />{zh?'手记与回顾':'Journals and reviews'}</button>
        <button type="button" onClick={()=>pick('transcripts')}><BotIcon name="dictation" />{zh?'录像音轨转写':'Audio transcripts'}</button>
      </div>}
    </div>
  </div>;
}
