// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { BotChatTurn, BotCompanion, BotMessage, BotRequest, BotResponse } from '../../src/shared/companion-bot';
import type { TopicWork } from '../../src/shared/topic-work';
import { WorkCard, WorkWindow } from '../../src/renderer/companion-bot/BotTopicWork';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | undefined, host: HTMLDivElement | undefined;
afterEach(async () => { await act(() => root?.unmount()); host?.remove(); root = undefined; host = undefined; });

const stamp = '2026-12-30T14:00:00.000Z';
const owner: BotCompanion = { id:'owner', name:'工作伙伴', persona:'', createdAt:stamp };
const work: TopicWork = {
  id:'work-1', conversationId:'room', owner:'owner', topicId:'topic-1', topicTitle:'网页开发', messageId:'message-1',
  goal:'完成网页开发', acceptance:'', state:'running', revision:3, created:stamp, updated:stamp,
  workspace:'separate', allowWrite:false,
  steps:[{ executor:'cli:codex', instruction:'检查页面并修复布局', after:[], state:'running', label:'Codex', attempts:[{
    id:'attempt-1', executor:'cli:codex', label:'Codex', started:stamp, state:'running', detail:'正在运行命令',
    events:[{ id:'event-1', at:stamp, kind:'tool', title:'运行命令', detail:'npm run test', state:'running' }],
  }] }],
};
const context = {
  zh:true, room:'room', owner, people:[owner], request:vi.fn<(input:BotRequest)=>Promise<BotResponse>>(async () => ({ ok:true })), refresh:vi.fn(async () => undefined),
};

const activeTurnMessage: BotMessage = {
  id:'reply-1', eventId:'event-1', conversationId:'room', senderId:'owner', senderName:'工作伙伴', content:'', sequence:2,
  status:'running', createdAt:stamp,
  execution:{status:'running',steps:[{id:'step-1',type:'tool_call',summary:'运行命令',toolName:'shell',at:stamp}]},
};

it('opens the work progress view directly on the concrete execution timeline', async () => {
  host = document.body.appendChild(document.createElement('div')); root = createRoot(host);
  await act(() => root!.render(<WorkCard ctx={context} work={work} expanded />));
  expect(host.querySelector('.bwork-process')).not.toBeNull();
  expect(host.querySelector('.bwork-process-events')).not.toBeNull();
  expect(host.textContent).toContain('运行命令');
  expect(host.querySelector<HTMLButtonElement>('.bwork-summary')?.getAttribute('aria-expanded')).toBe('true');
});

const turn = (replyId:string):BotChatTurn => ({
  conversationId:'room', companionId:'owner', state:'running', replyId, sourceId:'source-'+replyId, sourceSequence:1,
  preview:'检查页面 '+replyId, progress:{phase:'using-tool',toolName:'shell'},
});
it('opens the directory collapsed and toggles a live execution only on demand', async () => {
  host = document.body.appendChild(document.createElement('div')); root = createRoot(host);
  await act(() => root!.render(<WorkWindow {...context} jobs={[]} turns={[{
    conversationId:'room', companionId:'owner', state:'running', replyId:'reply-1', sourceId:'source-1', sourceSequence:1,
    preview:'让 Codex 检查页面', progress:{phase:'using-tool',toolName:'shell'},
  }]} messages={[activeTurnMessage]} current={{id:'topic-1',title:'网页开发'}} initial="" mode="view" close={vi.fn()} sent={vi.fn()} />));
  expect(host.textContent).toContain('工作便签目录');
  expect(host.textContent).toContain('运行命令');
  const toggle=host.querySelector<HTMLButtonElement>('.bwork-note-head')!;
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(host.querySelector('.bot-execution')).toBeNull();
  await act(()=>toggle.click());
  expect(host.querySelector('.bot-execution')).not.toBeNull();
  await act(()=>toggle.click());
  expect(host.querySelector('.bot-execution')).toBeNull();
});

it('loads only the selected reply outside the transcript and ignores late results for another note', async () => {
  let finish!:(value:BotResponse)=>void;
  const slow=new Promise<BotResponse>(resolve=>{finish=resolve;});
  const request=vi.fn(async (input:BotRequest):Promise<BotResponse>=>{
    if (input.type!=='work.turn') return {ok:false};
    if (input.replyId==='reply-1') return slow;
    return {ok:true,workTurn:{...activeTurnMessage,id:input.replyId,topic:{id:'second',title:'第二个话题'}}};
  });
  host = document.body.appendChild(document.createElement('div')); root = createRoot(host);
  await act(()=>root!.render(<WorkWindow {...context} jobs={[]} turns={[turn('reply-1'),turn('reply-2')]} messages={[]}
    request={request} initial="" mode="view" close={vi.fn()} sent={vi.fn()}/>));
  expect(request).not.toHaveBeenCalled();
  const buttons=host.querySelectorAll<HTMLButtonElement>('.bwork-note-head');
  await act(()=>buttons[0]!.click());
  await act(async()=>buttons[1]!.click());
  await act(async()=>finish({ok:true,workTurn:activeTurnMessage}));
  expect(request.mock.calls.map(([r])=>r)).toEqual([
    {type:'work.turn',conversationId:'room',replyId:'reply-1'},
    {type:'work.turn',conversationId:'room',replyId:'reply-2'},
  ]);
  expect(host.querySelector('.is-focused')?.textContent).toContain('第二个话题');
  expect(host.querySelectorAll('.bot-execution')).toHaveLength(1);
});

it('focuses the work note selected from the companion summary', async () => {
  const second: TopicWork = {
    ...work, id:'work-2', topicId:'topic-2', topicTitle:'大肥鱼图标', messageId:'message-2', goal:'制作大肥鱼 SVG',
  };
  host = document.body.appendChild(document.createElement('div')); root = createRoot(host);
  await act(() => root!.render(<WorkWindow {...context} jobs={[work,second]} turns={[]} messages={[]} current={{id:'topic-1',title:'网页开发'}} initial="" mode="view" focusId="work-2" close={vi.fn()} sent={vi.fn()} />));
  const entries = [...host.querySelectorAll<HTMLElement>('.bwork-notebook-entry')];
  expect(entries).toHaveLength(2);
  expect(entries[0]!.classList.contains('is-focused')).toBe(false);
  expect(entries[1]!.classList.contains('is-focused')).toBe(true);
  expect(entries[1]!.textContent).toContain('制作大肥鱼 SVG');
  expect(entries[0]!.querySelector('.bwork-process')).toBeNull();
  await act(()=>entries[0]!.querySelector<HTMLButtonElement>('.bwork-summary')!.click());
  expect(entries[0]!.querySelector('.bwork-process')).not.toBeNull();
  expect(entries[1]!.querySelector('.bwork-process')).toBeNull();
});

it('keeps the selected reply across live updates and hands modal focus back after inspecting issues or full history', async () => {
  const second:BotMessage = {...activeTurnMessage, id:'reply-2', execution:{status:'running',steps:[
    {id:'issue',type:'tool_call',toolName:'shell',at:stamp,status:'failed',text:'检查第二条',output:'仅第二条的异常'},
    {id:'running',type:'tool_call',toolName:'shell',at:stamp,status:'running',text:'再次检查'},
  ]}};
  const close=vi.fn();
  host = document.body.appendChild(document.createElement('div')); root = createRoot(host);
  const render = (ids:string[])=>act(()=>root!.render(<WorkWindow {...context} jobs={[work]} turns={ids.map(turn)}
    messages={[activeTurnMessage,second]} initial="" mode="view" focusId={second.id} close={close} sent={vi.fn()} />));
  await render(['reply-1','reply-2']);
  const heading = () => host!.querySelector<HTMLButtonElement>('.bwork-note-head[aria-expanded=true]')!;
  const directory = host.querySelector('dialog')!;
  expect(heading().textContent).toContain('reply-2');
  expect(document.activeElement).toBe(heading());
  expect(host.querySelectorAll('.bot-execution,.bwork-process')).toHaveLength(1);
  const issue=host.querySelector<HTMLButtonElement>('.bot-trace-issues')!;
  await act(()=>issue.click());
  expect(directory.open).toBe(false);
  expect(document.querySelector('.bot-trace-inspector')?.textContent).toContain('仅第二条的异常');
  await act(()=>document.querySelector<HTMLButtonElement>('.bot-trace-close')!.click());
  expect(directory.open).toBe(true);
  expect(close).not.toHaveBeenCalled();
  expect(heading().textContent).toContain('reply-2');
  await act(()=>host!.querySelector<HTMLButtonElement>('.bwork-note-head')!.click());
  await render(['reply-2','reply-1','reply-3']);
  expect(heading().textContent).toContain('reply-1');
  expect(host.querySelectorAll('.bot-execution')).toHaveLength(1);
  await act(()=>host!.querySelector<HTMLButtonElement>('.bot-trace-open')!.click());
  expect(directory.open).toBe(false);
  await render(['reply-2']);
  expect(document.querySelector('.bot-trace-dialog')).not.toBeNull();
  await act(()=>document.querySelector<HTMLButtonElement>('.bot-trace-close')!.click());
  expect(directory.open).toBe(true);
  expect(host.querySelector('.is-focused')).toBeNull();
  expect(close).not.toHaveBeenCalled();
});
