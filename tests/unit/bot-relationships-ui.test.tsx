// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BotCompanionEditor } from '../../src/renderer/companion-bot/BotCompanionEditor';
import type {
  BotCompanion, BotEvent, BotRelationship, BotRelationships, BotRequest, BotResponse, WorldlineBoxBotApi,
} from '../../src/shared/companion-bot';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => { await act(() => root.unmount()); host.remove(); });

const owner: BotCompanion = {id:'summer', name:'知夏', persona:'喜欢步行', createdAt:'2026-12-03T09:00:00Z'};
const peer = {...owner, id:'brook', name:'小溪'};
const relation: BotRelationship = {
  id: 8, targetId:peer.id, targetName:'旧名字', act:'set', kind:'teammate', stance:'collaborate',
  roomTitle:'工作室', head:true, undone:false, time:owner.createdAt,
};
const blank: BotRelationships = { path:'path-a', templateName:'午后', userName:'阿南', current:[], history:[] };
const reply = (details: Partial<BotRelationships> = {}) => ({ok:true, relationships:{...blank,...details}});
function button(label: string) {
  return Array.from(host.querySelectorAll('button')).find(el => el.getAttribute('aria-label') === label || el.textContent?.trim() === label)!;
}
const click = (label: string) => act(() => button(label).click());
const visible = (selector = '.bot-relationships') => host.querySelector(selector)?.textContent;

function fixture(handle: (input: Extract<BotRequest, {type: 'companion.relationships.list' | 'companion.relationships.undo'}>) => BotResponse | Promise<BotResponse>) {
  const requests: BotRequest[] = [], listeners = new Set<(event:BotEvent) => void>();
  const api: WorldlineBoxBotApi = {
    onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async request(input) {
      if (input.type !== 'companion.relationships.list' && input.type !== 'companion.relationships.undo') return {ok:true};
      requests.push(input);
      return handle(input);
    },
  };
  const choose = vi.fn();
  const render = (companion = owner, locale: 'zh-CN' | 'en' = 'zh-CN', initialSection: 'relationships'|'basics' = 'relationships') =>
    act(() => root.render(<BotCompanionEditor key={companion.id} kind="companion" companion={companion} companions={[owner,peer]}
      api={api} initialSection={initialSection} locale={locale} onChooseCharacter={choose} onSave={vi.fn()} onCancel={vi.fn()}/>));
  const emit = (event: BotEvent) => act(() => { for (const listener of listeners) listener(event); });
  return {render, emit, requests, choose};
}

it('keeps contact groups separate from a companion’s own view and follows owner changes only while visible', async () => {
  let value = reply({group:{id:'g1',name:'家人'}});
  const panel = fixture(() => value);
  await panel.render(owner, 'zh-CN', 'basics');
  expect(panel.requests).toHaveLength(0);
  await click('社会关系');
  expect(visible('.bot-relationship-group')).toContain('家人');
  expect(host.querySelector('.bot-relationship-current li')).toBeNull();
  await panel.emit({type:'growth-changed',companionId:peer.id});
  expect(panel.requests).toHaveLength(1);
  value = reply({current:[relation,{...relation,id:9,targetId:'user',targetName:'阿南',kind:'friend',stance:'candid'}]});
  await panel.emit({type:'growth-changed',companionId:owner.id});
  expect(visible('.bot-relationship-group')).toContain('未分组');
  expect(visible('.bot-relationship-current')).toContain('小溪搭档平等协作');
  expect(visible('.bot-relationship-current')).toContain('阿南（你）朋友坦诚相待');
  await click('切换角色卡');
  await click(peer.name);
  expect(panel.choose).toHaveBeenCalledWith(peer, 'relationships');
  await click('基本资料');
  await panel.emit({type:'growth-changed',companionId:owner.id});
  expect(panel.requests).toHaveLength(2);
});

it('marks relationships from the starting persona without presenting them as changes or edits', async () => {
  const panel = fixture(() => reply({current:[{...relation, initial:true, head:false}]}));
  await panel.render();
  expect(visible('.bot-relationship-current')).toContain('初始设定');
  expect(host.querySelector('.bot-relationship-history')).toBeNull();
  expect(host.querySelector('.bot-relationship-undo')).toBeNull();
});

it('undoes the latest release or current view with the path and record from the card', async () => {
  const release: BotRelationship = {...relation,id:9,act:'release'};
  const panel = fixture(input => {
    if (input.type === 'companion.relationships.list') return reply({history:[release, {...relation,head:false}]});
    if (input.record === release.id) return reply({current:[relation],history:[{...release,head:false,undone:true},relation]});
    return reply();
  });
  await panel.render();
  expect(host.querySelectorAll('.bot-relationship-undo')).toHaveLength(1);
  expect(visible('.bot-relationship-history')).toContain('放下「搭档」关系');
  await click('撤销与小溪的上次变化');
  await click('取消');
  expect(panel.requests).toHaveLength(1);
  await click('撤销与小溪的上次变化');
  await click('确认撤销');
  expect(panel.requests.at(-1)).toEqual({type:'companion.relationships.undo',companionId:owner.id,path:blank.path,record:release.id});
  expect(visible('.bot-relationship-history')).toContain('已撤销');
  expect(visible('.bot-relationship-current')).toContain('小溪');
  expect(host.querySelectorAll('.bot-relationship-undo')).toHaveLength(1);
  await click('撤销与小溪的上次变化');
  await click('确认撤销');
  expect(panel.requests.at(-1)).toMatchObject({record:relation.id});
  expect(host.querySelector('.bot-relationship-undo')).toBeNull();
});

it('ignores slow responses after an event or a character switch and pages history by cursor', async () => {
  let delayed: ((result:BotResponse) => void) | undefined;
  let stale = false;
  const panel = fixture(input => {
    if (input.companionId === peer.id) return reply({templateName:'夜间'});
    if (input.type === 'companion.relationships.list' && input.before) {
      if (stale) return new Promise<BotResponse>(resolve => {delayed = resolve;});
      return reply({history:[{...relation,roomTitle:'早期讨论',head:false}]});
    }
    return reply({current:[relation], history:[relation], before:8});
  });
  await panel.render();
  await click('下一页');
  expect(panel.requests.at(-1)).toMatchObject({companionId:owner.id,before:8});
  expect(visible()).toContain('早期讨论');
  expect(visible()).not.toContain('工作室');
  await click('上一页');
  expect(visible()).toContain('工作室');
  stale = true;
  await click('下一页');
  await panel.emit({type:'data-cleared',companionId:'*'});
  await act(() => delayed!(reply({templateName:'过期'})));
  expect(visible()).not.toContain('过期');
  await click('下一页');
  await panel.render(peer);
  await act(() => delayed!(reply({templateName:'过期'})));
  expect(visible()).toContain('夜间');
  expect(visible()).not.toContain('过期');
  expect(visible()).not.toContain('工作室');
});

it('retries a failed load and uses the English relationship labels', async () => {
  let error = true;
  const panel = fixture(() => error ? {ok:false,error:'Busy'} : reply({current:[relation]}));
  await panel.render(owner, 'en');
  expect(visible('.bot-relationships [role=alert]')).toContain('Busy');
  error = false;
  await click('Retry');
  expect(visible()).toContain('Teammate');
  expect(visible()).toContain('Work as equals');
  expect(visible()).not.toContain('Busy');
});
