import { useEffect, useRef, useState } from 'react';
import type { BotChatTurn, BotCompanion, BotRequest, BotResponse } from '../../shared/companion-bot';
import type { TopicWork, WorkAction, WorkEvent, WorkOptions, WorkPlan, WorkState } from '../../shared/topic-work';
import { BotIcon } from './BotIcon';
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

function useOptions({room,request}:Common) {
  const [options,setOptions]=useState<WorkOptions>();
  useEffect(()=>{
    let alive=true;
    void request({type:'work.options',conversationId:room}).then(response=>{if (alive && response.ok) setOptions(response.workOptions);});
    return ()=>{alive=false;};
  },[room,request]);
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

export function WorkCard({ctx,work:w,expanded=false}:{ctx:Common;work:TopicWork;expanded?:boolean}) {
  const {zh}=ctx;
  const [open,setOpen]=useState(expanded),[busy,setBusy]=useState(false);
  const [transfer,setTransfer]=useState<number>(),[confirm,setConfirm]=useState(false);
  const [failure,setFailure]=useState('');
  useEffect(()=>{if (expanded) setOpen(true);},[expanded]);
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
  const show=expanded || open || transfer!==undefined;
  return <section className="bwork-card" aria-label={w.goal} data-waiting={waiting(w.state)}>
    <button type="button" className="bwork-summary" onClick={()=>{setOpen(!show);setTransfer(undefined);}} aria-expanded={show}>
      <BotIcon name={w.state==='done'?'check':'list'}/>
      <span className="bwork-heading">{w.topicTitle}</span>
      <span className="bwork-status">{caption(w.state,zh)}</span>
      <BotIcon name="chevron-down"/>
    </button>
    {!finished && <div className="bwork-fact">{focus.label} · {focus.attempts.at(-1)?.detail || focus.instruction}</div>}
    {w.steps.length>1 && <div className="bwork-meter"><progress max={w.steps.length} value={done}/><span>{done} / {w.steps.length} {zh?'步':'steps'}</span></div>}
    {show && <>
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
  jobs:TopicWork[]; turns:BotChatTurn[]; current?:{id:string;title:string};
  initial:string; mode:'plan'|'view'; close():void; sent(text:string):void;
};
export function WorkWindow(ctx:WorkWindowProps) {
  const {zh,room,request,current,jobs}=ctx;
  const dialog=useRef<HTMLDialogElement>(null);
  const options=useOptions(ctx);
  const create=ctx.mode==='plan';
  const [goal,setGoal]=useState(ctx.initial),[acceptance,setAcceptance]=useState('');
  const [steps,setSteps]=useState<WorkPlan['steps']>([{executor:'self',instruction:'',after:[]}]);
  const [project,setProject]=useState(false),[write,setWrite]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const attempt=useRef<{key:string;id:string}>(undefined);
  const currentBusy=jobs.some(w=>w.topicId===current?.id);
  const [fresh,setFresh]=useState(!current || currentBusy);
  const external=steps.some(t=>t.executor.startsWith('cli:'));
  const acp=steps.some(t=>t.executor.startsWith('cli:') && t.executor!=='cli:codex');
  useEffect(()=>{
    const win=dialog.current!;
    win.showModal();
    return ()=>win.close();
  },[]);
  const change=(index:number,patch:Partial<WorkPlan['steps'][number]>)=>
    setSteps(old=>old.map((t,i)=>i===index?{...t,...patch}:t));
  const submit=async()=>{
    if (busy || !goal.trim() || steps.length>1 && steps.some(t=>!t.instruction.trim())) return;
    setBusy(true);setError('');
    try {
      const plan={goal:goal.trim(),acceptance:acceptance.trim(),steps:steps.map(t=>({...t,instruction:t.instruction.trim() || goal.trim()}))};
      const topicId=fresh?undefined:current?.id;
      const key=JSON.stringify([plan,topicId,project,write]);
      if (attempt.current?.key!==key) attempt.current={key,id:crypto.randomUUID()};
      const result=await request({type:'work.start',conversationId:room,topicId,requestId:attempt.current.id,plan,
        workspace:external && project?'project':'separate',allowWrite:external && write});
      if (result.ok) {
        ctx.sent(goal);ctx.close();await ctx.refresh();
      } else setError(result.error || (zh?'工作未能安排':'Could not start'));
    } finally {setBusy(false);}
  };
  const enter=async(topicId:string)=>{
    const r=await request({type:'topic.select',conversationId:room,topicId});
    if (r.ok) {ctx.close();await ctx.refresh();}
  };
  return <dialog className="bwork-window" ref={dialog} onCancel={ctx.close} aria-label={zh?'话题工作':'Topic work'}>
    <div className="bwork-title">
      <strong>{create?(zh?'安排工作':'Assign work'):(zh?'工作进度':'Work progress')}</strong>
      <button type="button" onClick={ctx.close} aria-label={zh?'关闭':'Close'}><BotIcon name="close"/></button>
    </div>
    {create?<form onSubmit={e=>{e.preventDefault();void submit();}}>
      <label>{zh?'交付目标':'Deliverable'}
        <textarea required maxLength={8000} rows={3} value={goal} onChange={e=>setGoal(e.target.value)}
          placeholder={zh?'例如，检查本次导出的图片并列出待修复项':'Describe the outcome'}/>
      </label>
      <label>{zh?'归属话题':'Topic'}
        <select value={!fresh && current?'current':'new'} onChange={e=>setFresh(e.target.value==='new')}>
          {current && <option disabled={currentBusy} value="current">{current.title}{currentBusy?(zh?' · 已有工作':' · Busy'):''}</option>}
          <option value="new">{zh?'另开话题，原话题继续':'Start a new topic'}</option>
        </select>
      </label>
      {steps.map((t,i)=><fieldset key={i}>
        <div className="bwork-row">
          <strong>{steps.length>1?(zh?'步骤 ':'Step ')+(i+1):zh?'执行者':'Executor'}</strong>
          <select aria-label={(zh?'执行者 ':'Executor ')+(i+1)} value={t.executor} onChange={e=>change(i,{executor:e.target.value})}>
            <Choices ctx={ctx} options={options}/>
          </select>
          {steps.length>1 && <button type="button" onClick={()=>setSteps(steps.filter((_,n)=>i!==n).map(s=>({...s,
            after:s.after.filter(p=>p!==i).map(p=>p>i?p-1:p)})))}>{zh?'移除':'Remove'}</button>}
        </div>
        {(steps.length>1 || t.instruction) && <textarea maxLength={4000} required rows={2} aria-label={(zh?'步骤要求 ':'Instruction ')+(i+1)}
          value={t.instruction} onChange={e=>change(i,{instruction:e.target.value})} placeholder={zh?'这一步具体做什么':'Step instructions'}/>}
        {i>0 && <div className="bwork-deps"><span>{zh?'等待完成':'Wait for'}</span>{steps.slice(0,i).map((_,n)=>
          <label key={n}><input type="checkbox" checked={t.after.includes(n)} onChange={e=>change(i,{after:e.target.checked?[...t.after,n]:t.after.filter(a=>a!==n)})}/>{zh?'步骤 ':'Step '}{n+1}</label>)}
          {!t.after.length && <span>{zh?'可并行':'Parallel'}</span>}</div>}
      </fieldset>)}
      {steps.length<8 && <button className="bwork-add" type="button" onClick={()=>setSteps([...steps,{executor:'self',instruction:'',after:[]}])}>
        <BotIcon name="plus"/>{zh?'拆成多个步骤':'Add a step'}
      </button>}
      <label>{zh?'验收条件（可选）':'Review criteria (optional)'}
        <input maxLength={1000} value={acceptance} onChange={e=>setAcceptance(e.target.value)} placeholder={zh?'填写后，每步等你验收再继续':'When set, review each step before proceeding'}/>
      </label>
      {external && <>
        <label className="bwork-check"><input type="checkbox" checked={project} onChange={e=>setProject(e.target.checked)}/>{zh?'在伙伴的项目目录执行':'Use the companion’s project folder'}</label>
        {steps.some(s=>s.executor==='cli:codex') && <label className="bwork-check"><input type="checkbox" checked={write} onChange={e=>setWrite(e.target.checked)}/>{zh?'允许 Codex 修改目录内文件':'Let Codex edit workspace files'}</label>}
        <Disclosure ctx={ctx} options={options} project={project} write={write} acp={acp}/>
      </>}
      {options?.warning && <div role="alert">{options.warning} {options.config}</div>}
      {error && <div role="alert">{error}</div>}
      <div className="bwork-buttons">
        <small>{zh?'仅派发这里的文字，不附带聊天和附件。':'Only this plan is shared, without chats or attachments.'}</small>
        <button disabled={busy || !goal.trim() || (external && !options) || (steps.length>1 && steps.some(t=>!t.instruction.trim()))}
          type="submit" className="primary">{external?(zh?'确认并委托':'Confirm'):(zh?'开始工作':'Start')}</button>
      </div>
    </form>:<div className="bwork-list">
      {jobs.map(job=><div key={job.id}><WorkCard ctx={ctx} work={job} expanded/>
        {current?.id!==job.topicId && <button type="button" onClick={()=>void enter(job.topicId)}>{zh?'进入话题':'Open topic'} ›</button>}</div>)}
      {ctx.turns.map(t=><div key={t.replyId} className="bwork-turn">
        <span>{t.preview || (zh?'附件消息':'Attachment')}</span>
        <small>{t.progress?.toolName || (t.state==='running'?(zh?'正在回复':'Replying'):(zh?'排队中':'Queued'))}</small>
        {t.topicId && current?.id!==t.topicId && <button type="button" onClick={()=>void enter(t.topicId!)}>{zh?'进入话题':'Open topic'}</button>}
      </div>)}
      {!jobs.length && !ctx.turns.length && <p>{zh?'当前工作已结束，交付保留在原话题。':'Results are in the original topic.'}</p>}
    </div>}
  </dialog>;
}
export function WorkSummary({jobs,turns,zh,open,assign}:{jobs:TopicWork[];turns:BotChatTurn[];zh:boolean;open():void;assign():void}) {
  const visible=jobs.slice(0,5), activeTurns=turns.filter(turn=>turn.state==='running');
  return <section className="bot-context-work" aria-label={zh?'工作进度':'Work progress'}>
    <div className="bot-context-work-head">
      <strong><BotIcon name="list" />{zh?'工作进度':'Work progress'}</strong>
      <div><button type="button" onClick={assign}>{zh?'安排':'Assign'}</button><button type="button" onClick={open}>{zh?'查看全部':'View all'}</button></div>
    </div>
    {visible.map(work=>{
      const done=work.steps.filter(step=>step.state==='done').length;
      const current=work.steps.find(step=>['running','queued','review','failed','unknown'].includes(step.state)) ?? work.steps[0];
      const attempt=current?.attempts.at(-1);
      return <button type="button" className="bot-context-work-item" key={work.id} onClick={open} data-waiting={waiting(work.state)}>
        <span className="bot-context-work-dot" />
        <span className="bot-context-work-copy"><strong title={work.goal}>{work.topicTitle}</strong><small>{caption(work.state,zh)} · {current?.label ?? ''}{attempt?.detail ? ' · '+attempt.detail : ''}</small></span>
        <span className="bot-context-work-progress"><progress max={work.steps.length} value={done}/><small>{done}/{work.steps.length}</small></span>
      </button>;
    })}
    {activeTurns.slice(0,2).map(turn=><button type="button" className="bot-context-work-item bot-context-work-turn" key={turn.replyId} onClick={open}>
      <span className="bot-context-work-dot" />
      <span className="bot-context-work-copy"><strong>{turn.preview || (zh?'当前对话':'Current chat')}</strong><small>{zh?'当前伙伴正在回复':'Companion is replying'}</small></span>
    </button>)}
    {!visible.length && !activeTurns.length && <p className="bot-context-work-empty">{zh?'暂无后台工作':'No background work'}</p>}
    {jobs.length>visible.length && <button type="button" className="bot-context-work-more" onClick={open}>{zh?`还有 ${jobs.length-visible.length} 项工作`:`${jobs.length-visible.length} more jobs`} <BotIcon name="chevron-right" /></button>}
  </section>;
}
