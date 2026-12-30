// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { BotCompanion, BotMessage, BotRequest, BotResponse } from '../../src/shared/companion-bot';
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
  zh:true, room:'room', owner, people:[owner], request:vi.fn(async (_input:BotRequest):Promise<BotResponse> => ({ ok:true })), refresh:vi.fn(async () => undefined),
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

it('shows a normal long-running chat turn as a work note with its native execution flow', async () => {
  host = document.body.appendChild(document.createElement('div')); root = createRoot(host);
  await act(() => root!.render(<WorkWindow {...context} jobs={[]} turns={[{
    conversationId:'room', companionId:'owner', state:'running', replyId:'reply-1', sourceId:'source-1', sourceSequence:1,
    preview:'让 Codex 检查页面', progress:{phase:'using-tool',toolName:'shell'},
  }]} messages={[activeTurnMessage]} current={{id:'topic-1',title:'网页开发'}} initial="" mode="view" close={vi.fn()} sent={vi.fn()} />));
  expect(host.textContent).toContain('工作便签目录');
  expect(host.textContent).toContain('运行命令');
  expect(host.querySelector('.bot-execution')).not.toBeNull();
});
