// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { botUiSharedLauncher } from '../fixtures/bot-ui-shared-launcher';
import { BotWorkspace } from '../../src/renderer/companion-bot/BotWorkspace';
import { BotChatContext } from '../../src/renderer/companion-bot/BotChatContext';
import { LocaleProvider } from '../../src/renderer/i18n';
import type { BotConversation, BotEvent, BotMessage, BotRequest, BotResponse, BotSnapshot, WorldlineBoxBotApi } from '../../src/shared/companion-bot';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | undefined, host: HTMLDivElement;
afterEach(async () => { await act(() => root?.unmount()); host?.remove(); root = undefined; });
const at = '2026-11-04T08:00:00Z';
const companions = ['Alice', 'Bob', 'Carol'].map(name => ({ id: name.toLowerCase(), name, persona: '', createdAt: at }));
const direct: BotConversation = { id: 'direct', kind: 'direct', title: 'Alice', memberIds: ['user', 'alice'], createdAt: at };
const peer: BotConversation = { id: 'pair', kind: 'peer', title: 'Bob × Alice', memberIds: ['bob', 'alice'], userRole: 'observer', createdAt: at };
const group: BotConversation = { id: 'group', kind: 'group', title: '一起讨论', memberIds: ['user', 'alice', 'bob'], ownerId: 'user', createdAt: at };
const message = (id: string, room: string, sender: string, content: string, status: BotMessage['status'] = 'sent'): BotMessage => ({ id, eventId: id, conversationId: room, senderId: sender, senderName: companions.find(person => person.id === sender)?.name ?? '我', content, createdAt: at, sequence: id.length, status });
const requests: BotRequest[] = [];
const activity = (sequence: number, senderName: string, preview: string) => ({ messageId: `sent-${sequence}`, sequence, senderName, preview, updatedAt: at });
let fixtureConversations: BotConversation[], fixtureActivity: NonNullable<BotSnapshot['conversationActivity']>, notify: ((event: BotEvent) => void) | undefined;
async function mount(override?: (input: BotRequest) => Promise<BotResponse> | undefined, initial?: { people?: BotSnapshot['companions']; rooms: BotConversation[]; activity: NonNullable<BotSnapshot['conversationActivity']> }) {
  requests.length = 0;
  fixtureConversations = initial?.rooms ?? [direct, peer, group];
  fixtureActivity = initial?.activity ?? { direct: activity(1, '我', '只在用户私聊里的历史。'), pair: activity(2, 'Bob', '我们在私聊里核对。') };
  const api: WorldlineBoxBotApi = {
    async request(input) {
      requests.push(input); const result = override?.(input); if (result) return result;
      if (input.type === 'state') {
        const room = input.conversationId ?? direct.id;
        const snapshot: BotSnapshot = { companions: initial?.people ?? companions, conversations: fixtureConversations, conversationActivity: fixtureActivity, messages: room === peer.id
          ? [message('bob-peer', room, 'bob', '我们在私聊里核对。'), { ...message('alice-peer', room, 'alice', '我正核对清单。', 'running'), progress: { phase: 'waiting-model' } }]
          : room === group.id ? [] : [message('direct-only', direct.id, 'user', '只在用户私聊里的历史。')], tasks: [], hasMore: false,
          runtime: { engine: 'dsh-native', memory: 'vcp-memory', embedding: 'bundled', activeLanes: 0, ready: true, dataRoot: 'isolated' } };
        return { ok: true, snapshot };
      }
      if (input.type === 'conversation.peer.open') return { ok: true, conversationId: peer.id };
      if (input.type === 'conversation.peer.join') return { ok: true, conversationId: group.id };
      if (input.type === 'conversation.open') return { ok: true, conversationId: direct.id };
      if (input.type === 'history.search') return { ok: true, history: { items: [], hasMore: false } };
      return { ok: true };
    },
    onEvent: listener => { notify = listener; return () => { notify = undefined; }; },
  };
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(() => root!.render(<LocaleProvider initialPreference="zh-CN"><BotWorkspace launcherApi={botUiSharedLauncher()} api={api} onOpenSettings={() => undefined} /></LocaleProvider>));
}
async function click(label: string, scope: ParentNode = document) {
  const button = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(item => item.getAttribute('aria-label') === label || item.textContent?.trim() === label);
  expect(button, label).toBeDefined(); await act(() => button!.click());
}
async function filterPeer() {
  const filter = host.querySelector<HTMLSelectElement>('.bot-list-filters select[aria-label="聊天类型"]')!;
  await act(() => { filter.value='peer'; filter.dispatchEvent(new Event('change',{bubbles:true})); });
}
async function select(title: string) { const button = [...host.querySelectorAll<HTMLButtonElement>('.bot-conversation')].find(item => item.querySelector('strong')?.textContent === title); expect(button).toBeDefined(); await act(() => button!.click()); }
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }

it('filters observed messages by topic without selecting a native conversation for either participant', async () => {
  const topic = {id:'delegation-1',conversationId:peer.id,title:'第一次委托',createdAt:at,updatedAt:at};
  await mount(input => input.type==='topic.list' ? Promise.resolve({ok:true,topics:[topic]}) : undefined);
  await select(peer.title);
  await click('筛选伙伴私聊话题');
  await act(() => new Promise(resolve=>setTimeout(resolve,20)));
  const row = host.querySelector<HTMLButtonElement>('.bot-topic-open')!;
  expect(row.textContent).toContain(topic.title);
  await act(() => row.click());
  expect(requests.filter(item=>item.type==='state'&&item.conversationId===peer.id).at(-1)).toMatchObject({viewTopicId:topic.id});
  await click('筛选伙伴私聊话题');
  await click('显示全部话题的消息');
  expect(requests.filter(item=>item.type==='state'&&item.conversationId===peer.id).at(-1)).not.toHaveProperty('viewTopicId');
  expect(requests.some(item=>item.type==='topic.select')).toBe(false);
});

it('shows a real two-actor peer conversation in the shared list with read-only history and no user controls', async () => {
  await mount(); await select(peer.title);
  const row = [...host.querySelectorAll('.bot-conversation')].find(item => item.querySelector('strong')?.textContent === peer.title)!;
  expect(row.textContent).toContain('伙伴私聊 · 旁观'); expect([...row.querySelectorAll<HTMLElement>('.bot-group-portrait')].map(item => item.dataset.companionId)).toEqual(['bob', 'alice']);
  expect(host.querySelector('.bot-chat-header')?.textContent).toContain('伙伴私聊 · 旁观');
  expect(host.querySelector('.bot-transcript')?.textContent).toContain('我们在私聊里核对。'); expect(host.querySelector('.bot-transcript')?.textContent).toContain('我正核对清单。');
  expect(host.querySelector('.bot-transcript')?.textContent).not.toContain('只在用户私聊里的历史');
  expect(host.querySelector('.bot-peer-observer-progress')?.textContent).toContain('等待模型响应');
  expect(host.querySelector('.bot-composer,.bot-chat-tasks,.bot-stop,.bot-group-policy,.bot-group-members-trigger')).toBeNull();
  expect(host.querySelector('.bot-peer-observer-dock')?.textContent).toContain('正在旁观伙伴私聊');
  await click('聊天记录', host.querySelector('.bot-peer-observer-dock')!);
  expect(document.querySelector('[role="dialog"][aria-label="聊天记录"]')).not.toBeNull();
  await act(() => new Promise(resolve => setTimeout(resolve, 350)));
  expect(requests.some(item => item.type === 'history.search' && item.conversationId === peer.id)).toBe(true);
  expect(requests.some(item => ['message.send', 'reply.cancel', 'memory.recall', 'task.list'].includes(item.type))).toBe(false);
});

it('opens a normal direct chat with the chosen participant even when both names match', async () => {
  const remote = {
    ...companions[0]!, id:'linked-alice', name:'Alice · LAPTOP-BHKIE703',
    linked:{peer:'pc-1', agent:'alice', device:'LAPTOP-BHKIE703', label:'Alice', phone:false, online:true, paused:false, available:true},
  };
  const linkedRoom = {...direct, id:'linked-direct', memberIds:['user',remote.id], title:remote.name};
  const pair = {...peer, title:'Alice × ' + remote.name, memberIds:['alice',remote.id]};
  await mount(input => input.type === 'conversation.open'
    ? Promise.resolve({ok:true,conversationId:input.companionId === remote.id ? linkedRoom.id : direct.id}) : undefined,
    {people:[companions[0]!,remote],rooms:[direct,linkedRoom,pair],activity:{}});
  for (const [source,id] of [['本机','alice'],[remote.linked.device,remote.id]] as const) {
    await act(() => host.querySelector('.bot-peer-summary')!.closest('button')!.click());
    const dock = host.querySelector('.bot-peer-observer-dock')!;
    expect([...dock.querySelectorAll('.bot-peer-direct .bot-companion-source')].map(tag => tag.textContent)).toEqual(['本机','E703']);
    await click(`与Alice (${source})单独聊`,dock);
    expect(requests.filter(item => item.type === 'conversation.open').at(-1)).toEqual({type:'conversation.open',companionId:id});
    expect(host.querySelector('.bot-peer-observer-dock')).toBeNull();
    expect(host.querySelector('.bot-composer textarea')).not.toBeNull();
    expect(host.querySelector('.bot-transcript')?.textContent).not.toContain('我们在私聊里核对。');
  }
  expect(requests.some(item => ['message.send','conversation.peer.join'].includes(item.type))).toBe(false);
});

it('pins and unpins the observed chat from the bottom actions without leaving it', async () => {
  await mount(input => {
    if (input.type !== 'conversation.pin') return;
    fixtureConversations = fixtureConversations.map(room => room.id === input.conversationId ? {...room,pinned:input.pinned} : room);
    return Promise.resolve({ok:true});
  });
  await select(peer.title);
  const dock = host.querySelector('.bot-peer-observer-dock')!;
  await click('置顶私聊', dock);
  expect(dock.querySelector('.bot-peer-pin')?.getAttribute('aria-pressed')).toBe('true');
  await click('取消置顶私聊', dock);
  expect(dock.querySelector('.bot-peer-pin')?.getAttribute('aria-pressed')).toBe('false');
  expect(requests.filter(input => input.type === 'conversation.pin')).toEqual([
    {type:'conversation.pin',conversationId:peer.id,pinned:true},
    {type:'conversation.pin',conversationId:peer.id,pinned:false},
  ]);
  expect(host.querySelector('.bot-composer')).toBeNull();
});

it('filters existing private messages directly without selecting people or creating an empty room', async () => {
  await mount(); expect(host.querySelector('.bot-sidebar-shortcuts')).toBeNull();
  await filterPeer();
  expect(document.querySelector('[role="dialog"]')).toBeNull(); expect(host.querySelectorAll('.bot-conversation')).toHaveLength(1);
  expect(host.querySelector('.bot-conversation')?.textContent).toContain('Bob：我们在私聊里核对。');
  expect(host.querySelector('.bot-peer-list-hint')).toBeNull();
  await select(peer.title); expect(host.querySelector('.bot-chat-header h2')?.textContent).toBe(peer.title);
  await click('消息'); expect(host.querySelectorAll('.bot-conversation')).toHaveLength(3);
  expect(requests.some(item => ['conversation.peer.open', 'message.send', 'conversation.create', 'world.event'].includes(item.type))).toBe(false);
});

it('creates or reuses a separate participant group without copying the private transcript', async () => {
  const pending = deferred<BotResponse>(); await mount(input => input.type === 'conversation.peer.join' ? pending.promise : undefined); await select(peer.title);
  if (host.querySelector('[aria-label="展开聊天信息"]')) await click('展开聊天信息');
  await click('创建群聊，一起参与', host.querySelector('.bot-peer-observer-dock')!);
  expect(host.querySelector<HTMLButtonElement>('.bot-peer-observer-dock button:last-child')!.disabled).toBe(true);
  await click('创建群聊，一起参与', host.querySelector('.bot-context-peer-members')!);
  expect(requests.filter(item => item.type === 'conversation.peer.join')).toEqual([{ type: 'conversation.peer.join', conversationId: peer.id }]);
  await act(() => pending.resolve({ ok: true, conversationId: group.id }));
  expect(host.querySelector('.bot-chat-header h2')?.textContent).toBe(group.title); expect(host.querySelector('.bot-composer textarea')).not.toBeNull();
  expect(host.querySelector('.bot-peer-observer-dock')).toBeNull(); expect(host.querySelector('.bot-transcript')?.textContent).not.toContain('我们在私聊里核对。');
  expect(requests.some(item => item.type === 'message.send')).toBe(false);
});

it('does not jump back to an old observed room when a delayed join finishes after navigating away', async () => {
  const pending = deferred<BotResponse>(); await mount(input => input.type === 'conversation.peer.join' ? pending.promise : undefined); await select(peer.title);
  await click('创建群聊，一起参与', host.querySelector('.bot-peer-observer-dock')!); await select(direct.title);
  await act(() => pending.resolve({ ok: true, conversationId: group.id }));
  expect(host.querySelector('.bot-chat-header h2')?.textContent).toBe(direct.title); expect(host.querySelector('.bot-composer textarea')).not.toBeNull();
});

it('adds a real incoming peer conversation and preview automatically without taking over the current chat', async () => {
  await mount(undefined, { rooms: [direct, group], activity: { direct: activity(10, '我', '现有私聊') } });
  expect(host.querySelectorAll('.bot-conversation')).toHaveLength(2);
  fixtureConversations = [direct, peer, group]; fixtureActivity = { ...fixtureActivity, pair: activity(11, 'Bob', '我们先核对交付顺序。') };
  await act(() => { notify?.({ type: 'changed', conversationId: peer.id }); }); await act(() => new Promise(resolve => setTimeout(resolve, 130)));
  expect(host.querySelector('.bot-chat-header h2')?.textContent).toBe(direct.title);
  const row = host.querySelector<HTMLElement>('.bot-conversation')!;
  expect(row.querySelector('strong')?.textContent).toBe(peer.title); expect(row.textContent).toContain('Bob：我们先核对交付顺序。');
  expect(row.querySelector('[aria-label="有新消息"]')).not.toBeNull(); expect(host.querySelector('[aria-label="伙伴私聊有新消息"]')).not.toBeNull();
  expect(requests.some(item => item.type === 'state' && item.conversationId === peer.id)).toBe(false);
  await select(peer.title); expect(host.querySelector('.bot-conversation-unread')).toBeNull();
  await click('聊天记录', host.querySelector('.bot-peer-observer-dock')!);
  fixtureActivity = { ...fixtureActivity, pair: activity(12, 'Bob', '这是查看历史期间收到的新消息。') };
  await act(() => { notify?.({ type: 'changed', conversationId: peer.id }); }); await act(() => new Promise(resolve => setTimeout(resolve, 130)));
  expect(host.querySelector('.bot-conversation-unread')).not.toBeNull();
  await click('关闭', document.querySelector('[role="dialog"][aria-label="聊天记录"]')!);
  expect(host.querySelector('.bot-conversation-unread')).toBeNull();
  fixtureActivity = { ...fixtureActivity, pair: activity(9, 'Bob', '更早的消息') };
  await act(() => { notify?.({ type: 'changed', conversationId: peer.id }); }); await act(() => new Promise(resolve => setTimeout(resolve, 130)));
  expect(host.querySelector('.bot-conversation-unread')).toBeNull();
  expect(requests.some(item => ['conversation.peer.open', 'message.send'].includes(item.type))).toBe(false);
});

it('shows an honest empty peer filter without offering an empty pair creator', async () => {
  await mount(undefined, { rooms: [direct, group], activity: {} }); await filterPeer();
  expect(host.querySelectorAll('.bot-conversation')).toHaveLength(0); expect(host.querySelector('.bot-peer-list-hint,.bot-sidebar-no-results')).toBeNull();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(requests.some(item => item.type === 'conversation.peer.open')).toBe(false);
});

it('gives observed peers a participant summary without exposing task or memory mutations', async () => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host); const memory = vi.fn(), join = vi.fn(), contact = vi.fn();
  await act(() => root!.render(<BotChatContext conversation={peer} companions={companions.slice(0, 2)} locale="zh-CN" onClose={() => undefined} onEdit={() => undefined} onMemory={memory} onMembers={() => undefined} onJoinPeer={join} onContact={contact} />));
  expect(host.textContent).toContain('两位伙伴的真实私聊'); expect(host.querySelector('.bot-context-brain,.bot-context-tasks,.bot-context-actions')).toBeNull(); expect(host.textContent).not.toContain('private task details');
  await click('创建群聊，一起参与', host); expect(join).toHaveBeenCalledOnce();
  await act(() => host.querySelector<HTMLButtonElement>('.bot-context-peer-members li>button')!.click()); expect(contact).toHaveBeenCalledWith('alice'); expect(memory).not.toHaveBeenCalled();
});
