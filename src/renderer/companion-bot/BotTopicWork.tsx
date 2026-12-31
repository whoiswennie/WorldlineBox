import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { BotChatTurn, BotCompanion, BotExecution, BotMessage, BotRequest, BotResponse } from '../../shared/companion-bot';
import { executionHistory } from '../../shared/companion-execution-history';
import { botReplyProgressLabel } from '../../shared/companion-bot-progress';
import { parseWorkNote, type TopicWork, type WorkAction, type WorkEvent, type WorkNoteTarget, type WorkOptions, type WorkState } from '../../shared/topic-work';
import { BotIcon } from './BotIcon';
import { BotExecutionDetails } from './BotExecutionDetails';
import { BotExecutionHistory, type TraceSelection } from './BotExecutionHistory';
import './bot-work.css';

type Common = {
  zh: boolean; room: string; owner: BotCompanion; people: BotCompanion[];
  request(input: BotRequest): Promise<BotResponse>; refresh(): Promise<void>;
};
const names:Record<WorkState,[string,string]> = {
  proposed:['等你确认','Proposed'],queued:['排队中','Queued'],running:['进行中','Running'],pausing:['正在停止','Stopping'],
  paused:['已暂停','Paused'],review:['等你验收','Review'],failed:['需要处理','Failed'],unknown:['待核实','Unconfirmed'],
  cancelled:['已取消','Cancelled'],done:['已完成','Complete'],
};
const waiting = (s:WorkState) => ['proposed','review','failed','unknown'].includes(s);
const caption=(s:WorkState,zh:boolean)=>names[s][zh?0:1];
const eventClock=(stamp:string,locale:string) => {
  const date=new Date(stamp);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString(locale,{hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
};
function visibleEvents(task:TopicWork['steps'][number], attempt:TopicWork['steps'][number]['attempts'][number] | undefined, zh:boolean):WorkEvent[] {
  if (!attempt) return [];
  if (attempt.events?.length) return attempt.events;
  const state=attempt.state==='running'?'running':attempt.state==='failed'?'failed':'done';
  const events:WorkEvent[]=[{id:attempt.id+':started',at:attempt.started,kind:'status',title:zh?'开始执行':'Started',detail:task.instruction,state}];
  if (attempt.detail && attempt.detail!=='正在准备') events.push({id:attempt.id+':detail',at:attempt.ended ?? attempt.started,kind:attempt.state==='failed'?'error':'status',title:attempt.detail, state});
  if (attempt.output) events.push({id:attempt.id+':result',at:attempt.ended ?? attempt.started,kind:'message',title:zh?'收到执行回报':'Received result',detail:attempt.output.slice(0,12000),state:'done'});
  return events;
}

function useOptions({room,request}:Common, enabled=true) {
  const [options,setOptions]=useState<WorkOptions>();
  useEffect(()=>{
    if (!enabled) return;
    let alive=true;
    void request({type:'work.options',conversationId:room}).then(response=>{if (alive && response.ok) setOptions(response.workOptions);});
    return ()=>{alive=false;};
  },[room,request,enabled]);
  return options;
}
function Choices({ctx,options}:{ctx:Common;options?:WorkOptions}) {
  return <>
    <option value="self">{ctx.owner.name}</option>
    {ctx.people.filter(p=>p.id!==ctx.owner.id && !p.linked && p.enabled!==false).map(p=>
      <option key={p.id} value={'peer:'+p.id}>{p.name}</option>)}
    {options?.executors.map(p=><option key={p.id} value={p.id}>{p.label}{p.protocol==='acp'?' · ACP':''}</option>)}
  </>;
}
function Disclosure({ctx,options,project,write,acp}:{ctx:Common;options?:WorkOptions;project:boolean;write:boolean;acp:boolean}) {
  return <div className="bwork-disclosure">
    {ctx.zh?'外部程序将收到目标、验收条件、本步骤、依赖结果和上次报告，可能发送给外部模型。':'External tools can send the goal, criteria, task, dependencies and last report to their model.'}
    <div>{project ? options?.workspace : ctx.zh?'使用单独的工作目录':'Uses a separate folder'} · {write?'Codex '+(ctx.zh?'可写入':'write'):'Codex '+(ctx.zh?'只读':'read-only')}</div>
    {acp && <div>{ctx.zh?'ACP 程序按自身权限运行。仅使用可信程序，盒子会拒绝额外授权。':'ACP tools run with their own privileges. Use trusted tools only. Additional requests are denied.'}</div>}
  </div>;
}
function Transfer({ctx,work,index,submit,close}:{ctx:Common;work:TopicWork;index:number;submit:(id:string,note:string)=>void;close:()=>void}) {
  const options=useOptions(ctx);
  const [executor,setExecutor]=useState('self'),[note,setNote]=useState('');
  return <div className="bwork-transfer">
    <label>{ctx.zh?'交给谁接手':'Hand off to'}
      <select value={executor} onChange={e=>setExecutor(e.target.value)}><Choices ctx={ctx} options={options}/></select>
    </label>
    <textarea maxLength={2000} rows={2} value={note} onChange={e=>setNote(e.target.value)}
      placeholder={ctx.zh?'已完成的部分、还需要做什么（可选）':'Optional handoff notes'}/>
    {executor.startsWith('cli:') && <Disclosure ctx={ctx} options={options} project={work.workspace==='project'} write={work.allowWrite} acp={executor!=='cli:codex'}/>}
    <div className="bwork-buttons">
      <button type="button" className="primary" onClick={()=>submit(executor,note)}>{ctx.zh?'确认交接':'Confirm handoff'}</button>
      <button type="button" onClick={close}>{ctx.zh?'返回':'Back'}</button>
    </div>
    {work.steps[index]?.attempts.length ? <small>{ctx.zh?'保留上次记录，接手方将重新核对。':'The previous attempt stays in history.'}</small>:null}
  </div>;
}

export function WorkCard({ctx,work:w,expanded=false,onToggle}:{ctx:Common;work:TopicWork;expanded?:boolean;onToggle?():void}) {
  const {zh}=ctx;
  const [open,setOpen]=useState(expanded),[busy,setBusy]=useState(false);
  const [transfer,setTransfer]=useState<number>(),[confirm,setConfirm]=useState(false);
  const [failure,setFailure]=useState('');
  const done=w.steps.filter(t=>t.state==='done').length;
  const finished=w.state==='done' || w.state==='cancelled';
  const focus=w.steps.find(t=>t.state===w.state) ?? w.steps[0]!;
  const act=async(action:WorkAction['action'],step?:number,executor?:string,note?:string)=>{
    setBusy(true);setFailure('');
    try {
      const result=await ctx.request({type:'work.action',conversationId:ctx.room,workId:w.id,revision:w.revision,action,step,executor,note});
      if (!result.ok) setFailure(result.error || (zh?'操作失败':'Action failed'));
      else {setTransfer(undefined);setConfirm(false);}
      await ctx.refresh();
    } finally {setBusy(false);}
  };
  const show=onToggle ? expanded : open;
  return <section className="bwork-card" aria-label={w.goal} data-waiting={waiting(w.state)}>
    <button type="button" className="bwork-summary" onClick={()=>{
      if (onToggle) onToggle(); else setOpen(!show);
      setTransfer(undefined);setConfirm(false);
    }} aria-expanded={show}>
      <span className="bwork-note-pin"><BotIcon name={w.state==='done'?'check':'list'}/></span>
      <span className="bwork-note-title"><strong title={w.topicTitle}>{w.topicTitle}</strong>
        {!show && w.goal!==w.topicTitle && <small title={w.goal}>{w.goal}</small>}
      </span>
      <span className="bwork-status">{caption(w.state,zh)}</span>
      <BotIcon name="chevron-down"/>
    </button>
    {show && <>
      {!finished && <div className="bwork-fact">{focus.label} · {focus.attempts.at(-1)?.detail || focus.instruction}</div>}
      {w.steps.length>1 && <div className="bwork-meter"><progress max={w.steps.length} value={done}/><span>{done} / {w.steps.length} {zh?'步':'steps'}</span></div>}
      <div className="bwork-brief">{w.goal}{w.acceptance && <div>{zh?'验收要求 · ':'Review · '}{w.acceptance}</div>}</div>
      <div className="bwork-process">{w.steps.map((t,i)=>{
        const a=t.attempts.at(-1);
        const blocked=t.after.filter(n=>w.steps[n]?.state!=='done');
        const events=visibleEvents(t,a,zh);
        return <article className="bwork-process-step" key={i} data-state={t.state}>
          <div className="bwork-process-rail"><span className="bwork-process-point">{t.state==='done' && <BotIcon name="check"/>}</span></div>
          <div className="bwork-process-body">
            <div className="bwork-process-head"><strong>{i+1}. {t.instruction}</strong><span>{caption(t.state,zh)}</span></div>
            <div className="bwork-process-meta">{t.label}{blocked.length>0 && (zh?' · 等待步骤 ':' · Waiting for ')+blocked.map(n=>n+1).join(', ')}</div>
            {a && <div className="bwork-process-current">{a.detail}</div>}
            {!!events.length && <div className="bwork-process-events">{events.map((event,index)=><details key={event.id} open={event.state==='running' && index===events.length-1}>
              <summary><span className="bwork-event-mark" data-state={event.state}>{event.state==='done' && <BotIcon name="check"/>}</span><time>{eventClock(event.at,zh?'zh-CN':'en-US')}</time><strong>{event.title}</strong><BotIcon name="chevron-right"/></summary>
              {event.detail && <pre>{event.detail}</pre>}
            </details>)}</div>}
            {a?.output && <details className="bwork-process-result" open={t.state==='review'}><summary>{zh?'交付结果':'Delivered result'}<BotIcon name="chevron-right"/></summary><div className="bwork-result">{a.output}</div></details>}
            {t.attempts.length>1 && <details className="bwork-attempts"><summary>{zh?'派工记录':'Attempts'} · {t.attempts.length}<BotIcon name="chevron-right"/></summary>
              {t.attempts.map(h=><div className="bwork-fact" key={h.id}>{new Date(h.started).toLocaleString(zh?'zh-CN':'en-US')} · {h.label} · {h.detail}{h.output && h.id!==a?.id && <div className="bwork-result">{h.output}</div>}</div>)}
            </details>}
          {!finished && transfer===i && <Transfer ctx={ctx} work={w} index={i} submit={(id,note)=>void act('handoff',i,id,note)} close={()=>setTransfer(undefined)}/>}
          {!finished && transfer!==i && <div className="bwork-buttons">
            {t.state==='review' && <button type="button" className="primary" disabled={busy} onClick={()=>void act('accept',i)}>{zh?'验收通过':'Accept'}</button>}
            {t.state==='unknown' && <button type="button" disabled={busy} onClick={()=>void act('resolve',i)}>{zh?'我已核实旧进程停止':'I verified the process has stopped'}</button>}
            {['queued','running'].includes(t.state) && <button type="button" disabled={busy} onClick={()=>void act('pause',i)}>{zh?'暂停此步':'Pause step'}</button>}
            {t.state==='paused' && <button type="button" disabled={busy} onClick={()=>void act('resume',i)}>{zh?'继续':'Resume'}</button>}
            {['failed','review'].includes(t.state) && <button type="button" disabled={busy} onClick={()=>void act('retry',i)}>{zh?'重新执行':'Retry'}</button>}
            {['queued','paused','failed','review'].includes(t.state) && <button type="button" disabled={busy} onClick={()=>setTransfer(i)}>{zh?'换人接手':'Hand off'}</button>}
          </div>}
          </div>
        </article>;
      })}</div>
      {w.state==='proposed' && w.steps.some(t=>t.executor.startsWith('cli:')) && <Disclosure ctx={ctx} project={false} write={false} acp={w.steps.some(t=>t.executor.startsWith('cli:') && t.executor!=='cli:codex')}/>}
      {!finished && <div className="bwork-buttons">
        {w.state==='proposed' && <button type="button" className="primary" disabled={busy} onClick={()=>void act('approve')}>{zh?'同意分工':'Approve plan'}</button>}
        {w.state!=='unknown' && <button type="button" disabled={busy} onClick={()=>confirm?void act('cancel'):setConfirm(true)}>{confirm?(zh?'确认停止全部步骤':'Confirm stop all steps'):(zh?'取消这项工作':'Cancel work')}</button>}
        {confirm && <button type="button" onClick={()=>setConfirm(false)}>{zh?'返回':'Back'}</button>}
      </div>}
    </>}
    {failure && <div role="alert">{failure}</div>}
  </section>;
}

type WorkWindowProps=Common & {
  jobs:TopicWork[]; total?:number; turns:BotChatTurn[]; current?:{id:string;title:string};
  messages?:BotMessage[]; initial:string; mode:'plan'|'view'; focusId?:string; close():void; sent(text:string):void;
  locate?(message:Pick<BotMessage,'conversationId'|'sequence'|'id'>):void;
};

function workNoteTargets(owner:BotCompanion, people:BotCompanion[], options?:WorkOptions):WorkNoteTarget[] {
  const all:WorkNoteTarget[]=[{executor:'self',label:owner.name},
    ...people.filter(person=>person.id!==owner.id && !person.linked && person.enabled!==false)
      .map(person=>({executor:'peer:'+person.id,label:person.name})),
    ...(options?.executors ?? []).map(executor=>({executor:executor.id,label:executor.label}))];
  const seen=new Set<string>();
  return all.filter(target=>!seen.has(target.executor) && seen.add(target.executor));
}

function activeWorkState(state:WorkState) {
  return !['done','cancelled'].includes(state);
}

type WorkHistory = { replyId:string; selection:TraceSelection; execution:BotExecution };

function useMissingTurn({room,request}:Common, turn?:BotChatTurn) {
  const [loaded,setLoaded]=useState<{id:string;message?:BotResponse['workTurn'];error?:string}>();
  const {replyId,progress,state}=turn ?? {};
  useEffect(()=>{
    if (!replyId) return;
    let live=true;
    void request({type:'work.turn',conversationId:room,replyId}).then(result=>{
      if (!live) return;
      const message=result.workTurn;
      if (result.ok && message?.id===replyId && message.conversationId===room) setLoaded({id:replyId,message});
      else setLoaded({id:replyId,error:result.error ?? ''});
    }).catch(()=>{if (live) setLoaded({id:replyId,error:''});});
    return ()=>{live=false;};
  },[room,request,replyId,state,progress?.phase,progress?.step,progress?.toolName]);
  return replyId && loaded?.id===replyId ? loaded : undefined;
}

function WorkTurnNote({ctx,turn,message,loadError,enter,expanded,onToggle,openHistory}:{
  ctx:WorkWindowProps;turn:BotChatTurn;message?:BotResponse['workTurn'];loadError?:string;enter(topicId:string):void;
  expanded:boolean;onToggle():void;openHistory(history:WorkHistory):void;
}) {
  const zh=ctx.zh;
  const execution=message?.execution;
  return <article className="bwork-turn-note" data-state={turn.state}>
    <button type="button" className="bwork-note-head" aria-expanded={expanded} onClick={onToggle}>
      <span className="bwork-note-pin"><BotIcon name={turn.state==='running'?'clock':'list'}/></span>
      <span className="bwork-note-title"><strong title={turn.preview}>{turn.preview || (zh?'未命名工作':'Untitled work')}</strong>
        <small>{message?.topic?.title && message.topic.title!==turn.preview
          ? (zh?'所属话题 · ':'Topic · ')+message.topic.title
          : turn.progress ? botReplyProgressLabel(turn.state,turn.progress,zh?'zh-CN':'en') : ctx.owner.name}</small></span>
      <span className="bwork-note-state">{turn.state==='running'?(zh?'进行中':'Running'):(zh?'排队中':'Queued')}</span>
      <BotIcon name="chevron-down"/>
    </button>
    {expanded && <>
      {execution ? <div className="bwork-turn-execution">
        <BotExecutionDetails execution={execution} locale={zh?'zh-CN':'en'} initiallyExpanded
          onOpenHistory={selection=>openHistory({replyId:turn.replyId,selection,execution})}/>
      </div> : <div className="bwork-note-fact">{loadError!==undefined ? loadError || (zh?'暂时无法读取这条记录':'This record is unavailable')
        : turn.progress?.toolName || (zh?'等待执行记录':'Waiting for activity')}</div>}
      <div className="bwork-note-actions">
        {message && ctx.locate && <button type="button" onClick={()=>ctx.locate?.(message)}><BotIcon name="history"/>{zh?'跳到聊天':'Jump to chat'}</button>}
        {turn.topicId && ctx.current?.id!==turn.topicId && <button type="button" onClick={()=>enter(turn.topicId!)}>{zh?'进入话题':'Open topic'} ›</button>}
      </div>
    </>}
  </article>;
}

function orderedNotes(jobs:TopicWork[],turns:BotChatTurn[]) {
  return [
    ...jobs.map(job=>({job,turn:undefined,time:Date.parse(job.updated || job.created),sequence:0})),
    ...turns.map(turn=>({job:undefined,turn,time:turn.createdAt ? Date.parse(turn.createdAt) : Number.MAX_SAFE_INTEGER,sequence:turn.sourceSequence})),
  ].sort((a,b)=>b.time-a.time || b.sequence-a.sequence);
}

export function WorkWindow(ctx:WorkWindowProps) {
  const {zh,room,request,current,turns,messages,focusId}=ctx;
  const [older,setOlder]=useState<TopicWork[]>([]);
  const jobs=[...new Map([...older,...ctx.jobs].map(job=>[job.id,job])).values()];
  const total=ctx.total ?? jobs.length;
  const dialog=useRef<HTMLDialogElement>(null);
  const selectedEntry=useRef<HTMLDivElement>(null);
  const create=ctx.mode==='plan';
  const options=useOptions(ctx,create);
  const [expandedId,setExpandedId]=useState(focusId);
  const toggle=(id:string)=>setExpandedId(open=>open===id?undefined:id);
  const [history,setHistory]=useState<WorkHistory>();
  const returnFocus=useRef<HTMLElement | null>(null);
  const [note,setNote]=useState(ctx.initial),[mentionQuery,setMentionQuery]=useState('');
  const [mentionOpen,setMentionOpen]=useState(false);
  const [project,setProject]=useState(false),[write,setWrite]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const attempt=useRef<{key:string;id:string}>(undefined);
  const noteInput=useRef<HTMLTextAreaElement>(null);
  const targets=useMemo(()=>workNoteTargets(ctx.owner,ctx.people,options),[ctx.owner,ctx.people,options]);
  const loadOlder=async()=>{
    setBusy(true); setError('');
    try {
      const reply=await request({type:'work.directory',conversationId:room,offset:jobs.length});
      if (!reply.ok || !reply.workDirectory) throw Error(reply.error || (zh?'读取便签失败':'Could not read notes'));
      setOlder(previous=>previous.concat(reply.workDirectory!));
    } catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  };
  const currentBusy=jobs.some(w=>w.topicId===current?.id && activeWorkState(w.state));
  const [fresh,setFresh]=useState(!current || currentBusy);
  const parsed=useMemo(()=>parseWorkNote(note,targets),[note,targets]);
  const external=parsed.steps.some(t=>t.executor.startsWith('cli:'));
  const acp=parsed.steps.some(t=>t.executor.startsWith('cli:') && t.executor!=='cli:codex');
  const suggestions=targets.filter(target=>!mentionQuery || target.label.toLocaleLowerCase().includes(mentionQuery.toLocaleLowerCase())).slice(0,8);
  const byMessage=useMemo(()=>new Map((messages ?? []).map(message=>[message.id,message])),[messages]);
  const missing=useMissingTurn(ctx,expandedId && !byMessage.has(expandedId) ? turns.find(turn=>turn.replyId===expandedId) : undefined);
  const trace=history && (byMessage.get(history.replyId)?.execution ?? missing?.message?.execution ?? history.execution);
  const items=useMemo(()=>trace ? executionHistory(trace,zh?'zh-CN':'en') : [],[trace,zh]);
  // A native modal makes the shell portal inert. Keep the directory mounted
  // but leave the top layer while the independent history view owns focus.
  useLayoutEffect(()=>{
    if (history) return;
    const win=dialog.current!;
    win.showModal();
    if (returnFocus.current?.isConnected) returnFocus.current.focus({preventScroll:true});
    returnFocus.current=null;
    return ()=>win.close();
  },[history]);
  const selectedPresent=!!expandedId && (jobs.some(job=>job.id===expandedId) || turns.some(turn=>turn.replyId===expandedId));
  useLayoutEffect(()=>{
    const entry=selectedEntry.current;
    if (!selectedPresent || !entry) return;
    entry.querySelector<HTMLButtonElement>('.bwork-summary, .bwork-note-head')?.focus({preventScroll:true});
    const viewport=entry.parentElement;
    const tall=viewport && entry.offsetHeight>viewport.clientHeight;
    entry.scrollIntoView?.({block:tall?'start':'nearest',behavior:'instant'});
  },[expandedId,selectedPresent]);
  const openHistory=(view:WorkHistory)=>{
    returnFocus.current=document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setHistory(view);
  };
  const changeNote=(value:string)=>{
    setNote(value);
    const cursor=noteInput.current?.selectionStart ?? value.length;
    const match=value.slice(0,cursor).match(/(^|[\s([（【])@([^\s@]*)$/u);
    setMentionQuery(match?.[2] ?? '');
    setMentionOpen(!!match);
  };
  const insertMention=(target:WorkNoteTarget)=>{
    const cursor=noteInput.current?.selectionStart ?? note.length;
    const before=note.slice(0,cursor), match=before.match(/(^|[\s([（【])@([^\s@]*)$/u);
    const token=match?.[0] ?? '', prefix=match?.[1] ?? '';
    const from=match ? cursor-token.length+prefix.length : cursor;
    const next=note.slice(0,from)+'@'+target.label+' '+note.slice(cursor);
    setNote(next);setMentionOpen(false);setMentionQuery('');
    requestAnimationFrame(()=>{noteInput.current?.focus();const position=from+target.label.length+2;noteInput.current?.setSelectionRange(position,position);});
  };
  const submit=async()=>{
    if (busy || !note.trim() || (external && !options)) return;
    setBusy(true);setError('');
    try {
      const plan={goal:parsed.goal,acceptance:'',steps:parsed.steps};
      const topicId=fresh?undefined:current?.id;
      const key=JSON.stringify([plan,topicId,project,write]);
      if (attempt.current?.key!==key) attempt.current={key,id:crypto.randomUUID()};
      const result=await request({type:'work.start',conversationId:room,topicId,requestId:attempt.current.id,plan,
        workspace:external && project?'project':'separate',allowWrite:external && write});
      if (result.ok) {
        ctx.sent(note);ctx.close();await ctx.refresh();
      } else setError(result.error || (zh?'工作未能安排':'Could not start'));
    } finally {setBusy(false);}
  };
  const enter=async(topicId:string)=>{
    const r=await request({type:'topic.select',conversationId:room,topicId});
    if (r.ok) {ctx.close();await ctx.refresh();}
  };
  const locateWork=(work:TopicWork)=>{
    const message=byMessage.get(work.deliveryId ?? work.messageId);
    if (message && ctx.locate) ctx.locate(message);
  };
  return <><dialog className="bwork-window" ref={dialog} onCancel={ctx.close} aria-label={zh?'话题工作':'Topic work'}>
    <div className="bwork-title">
      <strong>{create?(zh?'新建工作便签':'New work note'):(zh?'工作便签目录':'Work notebook')}</strong>
      <button type="button" onClick={ctx.close} aria-label={zh?'关闭':'Close'}><BotIcon name="close"/></button>
    </div>
    {create?<form className="bwork-note-compose" onSubmit={e=>{e.preventDefault();void submit();}}>
      <div className="bwork-note-paper">
        <div className="bwork-note-paper-label">{zh?'工作便签':'WORK NOTE'}</div>
        <textarea ref={noteInput} required maxLength={8000} rows={8} value={note} onChange={e=>changeNote(e.target.value)}
          onFocus={()=>setMentionOpen(/(^|[\s([（【])@[^\s@]*$/u.test(note.slice(0,noteInput.current?.selectionStart ?? note.length)))}
          placeholder={zh?'像写便签一样描述你想完成的事。可以写背景、目标、交付方式，也可以用 @ 指定伙伴或 CLI。':'Write the work like a note. Add context, outcome and @mentions for companions or CLIs.'}/>
        {mentionOpen && suggestions.length>0 && <div className="bwork-mention-menu" role="listbox">
          {suggestions.map(target=><button key={target.executor} type="button" role="option" onMouseDown={event=>event.preventDefault()} onClick={()=>insertMention(target)}>
            <span>@{target.label}</span><small>{target.executor.startsWith('cli:')?'CLI':target.executor==='self'?(zh?'当前伙伴':'Current companion'):(zh?'伙伴':'Companion')}</small>
          </button>)}
        </div>}
        <div className="bwork-note-paper-foot">
          <span>{zh?'输入 @ 选择执行者':'Type @ to choose an executor'}</span>
          <span>{note.length}/8000</span>
        </div>
      </div>
      <div className="bwork-note-routing">
        <strong>{zh?'识别到的执行者':'Detected executors'}</strong>
        {parsed.mentions.length ? parsed.mentions.map(target=><span key={target.executor}>@{target.label}</span>) : <small>{zh?'未指定时由当前伙伴处理':'Current companion handles it when none is specified'}</small>}
      </div>
      <div className="bwork-note-topic">
        <span>{zh?'归属':'Topic'}</span>
        {current && <button type="button" className={!fresh?'is-selected':''} disabled={currentBusy} onClick={()=>setFresh(false)}>{current.title}{currentBusy?(zh?' · 进行中':' · Busy'):''}</button>}
        <button type="button" className={fresh?'is-selected':''} onClick={()=>setFresh(true)}>{zh?'新建话题':'New topic'}</button>
      </div>
      {external && <div className="bwork-note-options">
        <label className="bwork-check"><input type="checkbox" checked={project} onChange={e=>setProject(e.target.checked)}/>{zh?'使用项目目录':'Use project folder'}</label>
        {parsed.steps.some(step=>step.executor==='cli:codex') && <label className="bwork-check"><input type="checkbox" checked={write} onChange={e=>setWrite(e.target.checked)}/>{zh?'允许 Codex 写入文件':'Allow Codex to write files'}</label>}
        <Disclosure ctx={ctx} options={options} project={project} write={write} acp={acp}/>
      </div>}
      {options?.warning && <div role="alert">{options.warning} {options.config}</div>}
      {error && <div role="alert">{error}</div>}
      <div className="bwork-note-submit">
        <small>{zh?'伙伴会根据便签内容整理执行步骤。':'The companion will turn this note into executable steps.'}</small>
        <button disabled={busy || !note.trim() || (external && !options)} type="submit" className="primary">{busy?(zh?'正在安排…':'Assigning…'):(zh?'保存并开始':'Save and start')}</button>
      </div>
    </form>:<div className="bwork-notebook">
      <div className="bwork-notebook-intro"><div><BotIcon name="list"/><strong>{zh?'全部工作便签':'All work notes'}</strong></div><small>{zh?`${total+turns.length} 项记录 · 进行中的会实时更新`:`${total+turns.length} notes · live work updates here`}</small></div>
      {orderedNotes(jobs,turns).map(({job,turn})=>job ? <div className={`bwork-notebook-entry${job.id===expandedId?' is-focused':''}`} key={job.id}
        ref={job.id===expandedId ? selectedEntry : undefined}>
        <WorkCard ctx={ctx} work={job} expanded={job.id===expandedId} onToggle={()=>toggle(job.id)}/>
        {job.id===expandedId && <div className="bwork-note-actions">
          {byMessage.has(job.deliveryId ?? job.messageId) && ctx.locate && <button type="button" onClick={()=>locateWork(job)}><BotIcon name="history"/>{zh?'跳到交付':'Jump to delivery'}</button>}
          {current?.id!==job.topicId && <button type="button" onClick={()=>void enter(job.topicId)}>{zh?'进入话题':'Open topic'} ›</button>}
        </div>}
      </div> : <div className={`bwork-notebook-entry${turn.replyId===expandedId?' is-focused':''}`} key={turn.replyId}
        ref={turn.replyId===expandedId ? selectedEntry : undefined}>
        <WorkTurnNote ctx={ctx} turn={turn} message={byMessage.get(turn.replyId) ?? (turn.replyId===missing?.id ? missing.message : undefined)}
          loadError={turn.replyId===missing?.id ? missing.error : undefined} enter={enter}
          expanded={turn.replyId===expandedId} onToggle={()=>toggle(turn.replyId)} openHistory={openHistory}/>
      </div>)}
      {total>jobs.length && <button className="bwork-more" type="button" disabled={busy} onClick={loadOlder}>{zh?'加载更早的便签':'Load older notes'}</button>}
      {error && <div role="alert">{error}</div>}
      {!jobs.length && !turns.length && <div className="bwork-notebook-empty"><BotIcon name="check"/><strong>{zh?'还没有工作便签':'No work notes yet'}</strong><span>{zh?'从聊天摘要中的“安排”开始记录一项工作。':'Use Assign in the chat summary to create a note.'}</span></div>}
    </div>}
  </dialog>
  {history && trace && <BotExecutionHistory locale={zh?'zh-CN':'en'} items={items} running={trace.status==='running'}
    initial={history.selection} close={()=>setHistory(undefined)}/>}
  </>;
}
export function WorkSummary({jobs,total=jobs.length,active=jobs,turns,zh,open,assign}:{
  jobs:TopicWork[];total?:number;active?:TopicWork[];turns:BotChatTurn[];zh:boolean;open(workId?:string):void;assign():void;
}) {
  const latest=orderedNotes(jobs,turns)[0];
  const count=total+turns.length;
  const running=active.filter(job=>job.state==='running'||job.state==='pausing').length+turns.filter(turn=>turn.state==='running').length;
  const queued=active.filter(job=>job.state==='queued').length+turns.filter(turn=>turn.state==='queued').length;
  const pending=active.filter(job=>waiting(job.state)||job.state==='paused').length;
  return <section className="bot-context-work" aria-label={zh?'工作便签':'Work notebook'}>
    <div className="bot-context-work-head">
      <strong><BotIcon name="list" />{zh?'工作便签':'Work notebook'}</strong>
      <div><button type="button" onClick={assign}>{zh?'新便签':'New note'}</button><button type="button" onClick={()=>open()}>{zh?'查看目录':'Open notebook'}</button></div>
    </div>
    <div className="bot-context-work-stats">
      <strong>{zh?`共 ${count} 项`:`${count} total`}</strong>
      {!!count && <>
        <span>{zh?'进行中':'Running'} {running}</span>
        <span>{zh?'排队':'Queued'} {queued}</span>
        <span data-waiting={pending>0}>{zh?'待处理':'Attention'} {pending}</span>
      </>}
    </div>
    {latest?.job && (() => {
      const work=latest.job;
      const done=work.steps.filter(step=>step.state==='done').length;
      const current=work.steps.find(step=>['running','queued','review','failed','unknown'].includes(step.state)) ?? work.steps[0];
      const attempt=current?.attempts.at(-1);
      return <button type="button" className="bot-context-work-item" key={work.id} onClick={()=>open(work.id)} data-waiting={waiting(work.state)}>
        <span className="bot-context-work-dot" />
        <span className="bot-context-work-copy"><strong title={work.goal}>{work.topicTitle}</strong><small>{caption(work.state,zh)} · {current?.label ?? ''}{attempt?.detail ? ' · '+attempt.detail : ''}</small></span>
        <span className="bot-context-work-progress"><progress max={work.steps.length} value={done}/><small>{done}/{work.steps.length}</small></span>
      </button>;
    })()}
    {latest?.turn && <button type="button" className="bot-context-work-item bot-context-work-turn" key={latest.turn.replyId} onClick={()=>open(latest.turn.replyId)}>
      <span className="bot-context-work-dot" />
      <span className="bot-context-work-copy"><strong>{latest.turn.preview || (zh?'当前对话':'Current chat')}</strong>
        <small>{latest.turn.state==='queued' ? caption('queued',zh) : latest.turn.progress ? botReplyProgressLabel(latest.turn.state,latest.turn.progress,zh?'zh-CN':'en') : zh?'当前伙伴正在回复':'Companion is replying'}</small></span>
    </button>}
    {!latest && <p className="bot-context-work-empty">{zh?'暂无后台工作':'No background work'}</p>}
  </section>;
}
