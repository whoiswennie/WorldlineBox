// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { LocaleProvider } from '../../src/renderer/i18n';
import { BotWorkspace } from '../../src/renderer/companion-bot/BotWorkspace';
import type { BotConversation, BotEvent, BotMessage, BotRequest, BotSnapshot, WorldlineBoxBotApi } from '../../src/shared/companion-bot';
import type { BotMemoryGraph } from '../../src/shared/companion-memory-graph';
import { botUiSharedLauncher } from '../fixtures/bot-ui-shared-launcher';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const at = '2026-12-01T11:00:00Z', noteId = '1'.repeat(64), query = 'Which game build introduced the menu?';
const group: BotConversation = { id: 'room', title: '设计组', kind: 'group', memberIds: ['user', 'alice', 'bob', 'linked', 'disabled'], createdAt: at, ownerId: 'user' };
const direct: BotConversation = { id: 'direct', title: 'Alice', kind: 'direct', memberIds: ['user', 'alice'], createdAt: at };
const companions: BotSnapshot['companions'] = [
  { id: 'alice', name: 'Alice', persona: '', createdAt: at }, { id: 'bob', name: 'Bob', persona: '', createdAt: at },
  { id: 'linked', name: 'Linked', persona: '', createdAt: at, linked: { peer: 'remote', agent: 'remote', device: 'test', phone: false, online: true, paused: false, available: true, label: 'Remote' } },
  { id: 'disabled', name: 'Disabled', persona: '', createdAt: at, enabled: false },
];
const message = (id: string, sequence: number, senderId: string, status: BotMessage['status'] = 'sent'): BotMessage =>
  ({ id, eventId: 'event-' + id, senderId, senderName: senderId, conversationId: group.id, createdAt: at, sequence, content: id, status });
const rows: BotMessage[] = [
  { ...message('question', 1, 'user'), content: '第一行\n第二行  ' }, message('reply', 2, 'bob'), message('remote', 3, 'linked'),
  message('partial', 4, 'alice', 'failed'), message('stopped', 5, 'alice', 'cancelled'),
  { ...message('running', 6, 'alice', 'running'), content: '', execution: { status: 'running', sessionId: 'live-session',
    steps: [{ id: 'work', at, type: 'tool_call', toolName: 'read_file', text: 'live-file' }] } },
  message('queued', 7, 'alice', 'queued'), message('off', 8, 'disabled'),
  { ...message('not-sent', 9, 'user', 'failed'), eventId: '' },
  { ...message('early', 10, 'bob', 'running'), content: '' },
  { ...message('blank', 11, 'user'), content: '  ' },
];
const graph: BotMemoryGraph = { root: 'turn', revision: 'rev', recorded: true, toolsRecorded: true, partial: false, query, replyCompanionIds: ['bob'],
  nodes: [{ id: 'turn', kind: 'message', title: 'Message' }, { id: 'entry', kind: 'note', title: 'Menu design', noteId }],
  edges: [{ from: 'turn', to: 'entry', kind: 'retrieved' }] };
let root: Root, host: HTMLDivElement, requests: BotRequest[];
const events = new Set<(event: BotEvent) => void>();
afterEach(async () => { await act(() => root.unmount()); host.remove(); events.clear(); vi.restoreAllMocks(); });
async function mount(room = group, locale: 'zh-CN' | 'en' = 'zh-CN', replyExecution?: BotMessage['execution'], turn = graph) {
  requests = [];
  const api: WorldlineBoxBotApi = {
    onEvent(listener) { events.add(listener); return () => { events.delete(listener); }; },
    async request(request) {
      requests.push(request);
      switch (request.type) {
        case 'state': return { ok: true, snapshot: {
          companions, conversations: [room, direct], messages: request.conversationId === direct.id ?
            [{ ...message('other', 1, 'alice'), conversationId: direct.id }] :
              rows.map(row => row.id === 'reply' ? { ...row, execution: replyExecution } : row), tasks: [], hasMore: false,
          runtime: { engine: 'dsh-native', memory: 'vcp-memory', embedding: 'bundled', activeLanes: 0, ready: true, dataRoot: 'test' },
        } };
        case 'memory.graph': return { ok: true, memory: { ...turn, replyMessageId: request.messageId, recorded: request.companionId === 'bob' } };
        case 'memory.dshContext': return { ok: true, dshContext: { source: 'dsh-native-context', sessionId: 'live-session',
          state: 'empty', sampledAt: at, entries: [], totalEntries: 0 } };
        case 'memory.catalog': return { ok: true, memory: { items: [], tags: [] } };
        case 'memory.note': return { ok: true, memory: { id: noteId, checksum: '0'.repeat(32), indexState: 'indexed', tags: [], createdAt: at, content: 'Full menu entry' } };
        case 'memory.riverFix': return { ok: true, memory: { command: 'Status', files: [], generation: 1 } };
        case 'memory.maintenance.list': return { ok: true, memory: { items: [] } };
        default: return { ok: true };
      }
    },
  };
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<LocaleProvider initialPreference={locale}><BotWorkspace api={api} launcherApi={botUiSharedLauncher()} onOpenSettings={() => undefined} /></LocaleProvider>));
}
const anchor = (id: string) => host.querySelector<HTMLButtonElement>('[data-bot-message="' + id + '"] .bot-message-memory-open');
const inspector = () => host.querySelector<HTMLElement>('[aria-label="消息记忆"]')!;
async function click(button: HTMLElement | null) {
  expect(button).toBeTruthy();
  await act(async () => { button!.focus(); button!.click(); });
}
async function manage(label: string) {
  if (!inspector().querySelector('.bmm-actions')) await click(inspector().querySelector('[data-view="sources"]'));
  return click([...inspector().querySelectorAll('button')].find(btn => btn.textContent?.trim() === label) ?? null);
}
function back() { return click(host.querySelector('[aria-label="关闭记忆工作台"]')); }

it('shows only the selected reply’s non-memory tools from the timeline and excludes private event bodies', async () => {
  await mount(group, 'zh-CN', { status: 'succeeded', steps: [
    { id: 'first', type: 'tool_call', toolName: 'read_file', at, text: 'menu.txt', output: 'file contents' },
    { id: 'second', type: 'tool_call', toolName: 'memory_search', at, text: 'raw query', output: 'raw result' },
    { id: 'third', type: 'reasoning', at, text: 'private event' },
  ] });
  await click(anchor('reply'));
  await click(inspector().querySelector('[data-view="timeline"]'));
  await click(inspector().querySelector('.bmm-other-tools'));
  const dialog = document.querySelector('.bot-trace-dialog')!;
  expect(dialog.querySelectorAll('.bot-trace-list button')).toHaveLength(1);
  expect(dialog.textContent).toContain('file contents');
  expect(dialog.textContent).toContain('menu.txt');
  expect(dialog.textContent).not.toMatch(/raw query|raw result|private event/);
  await click(dialog.querySelector('.bot-trace-close'));
  await click(inspector().querySelector('[aria-label="关闭消息记忆"]'));
  await click(anchor('partial'));
  await click(inspector().querySelector('[data-view="timeline"]'));
  expect(inspector().querySelector('.bmm-other-tools')).toBeNull();
});

it('anchors the inspector on real chat messages and only offers the author for a group reply', async () => {
  await mount();
  expect(requests.some(r => r.type === 'memory.graph')).toBe(false);
  for (const id of ['reply', 'partial', 'stopped', 'running', 'early']) expect(anchor(id)?.getAttribute('title'), id).toBe('查看记忆');
  for (const id of ['question', 'remote', 'queued', 'off', 'not-sent', 'blank']) expect(anchor(id), id).toBeNull();
  expect(host.querySelector('[data-bot-message="question"] [aria-label="朗读"]')).toBeNull();
  expect(host.querySelector('[data-bot-message="reply"] [aria-label="复制"]')).toBeTruthy();
  await click(anchor('reply'));
  expect(requests.filter(r => r.type === 'memory.graph')).toEqual([{ type: 'memory.graph', conversationId: 'room', companionId: 'bob', messageId: 'reply' }]);
  expect(inspector().querySelector('[aria-label="选择伙伴"]')).toBeNull();
  await click(inspector().querySelector('[aria-label="关闭消息记忆"]'));
  expect(document.activeElement).toBe(anchor('reply'));
});

it('offers only copy below user text and preserves its line breaks and spaces', async () => {
  await mount();
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
  const buttons = host.querySelectorAll<HTMLButtonElement>('[data-bot-message="question"] .bot-message-actions button');
  expect(buttons).toHaveLength(1);
  expect(buttons[0]!.getAttribute('aria-label')).toBe('复制');
  expect(host.querySelector('[data-bot-message="blank"] .bot-message-actions')).toBeNull();
  await click(buttons[0]!);
  expect(write).toHaveBeenCalledWith('第一行\n第二行  ');
  expect(buttons[0]!.title).toBe('已复制');
  expect(requests.some(r => r.type.startsWith('memory.'))).toBe(false);
});

it('opens the matching live reply and DSH context without reading memory on each text update', async () => {
  await mount();
  const actions = host.querySelector('[data-bot-message="running"] .bot-message-actions[data-live="true"]')!;
  expect(actions.querySelector('[title="在 DSH 工作台查看会话"]')).toBeTruthy();
  expect(actions.querySelector('.bot-message-memory-open')).toBeTruthy();
  expect(actions.querySelector('[aria-label="复制"]')).toBeNull();
  const stream = (text: string) => act(() => {
    for (const notify of events) notify({ type: 'text', conversationId: 'room', messageId: 'running', text });
  });
  await stream('最新片段');
  expect(requests.some(r => r.type.startsWith('memory.'))).toBe(false);
  await click(anchor('running'));
  await stream('最新片段二');
  const target = { conversationId: 'room', companionId: 'alice', messageId: 'running' };
  expect(requests.filter(r => r.type === 'memory.graph')).toEqual([{ type: 'memory.graph', ...target }]);
  await click(inspector().querySelector('[data-view="timeline"]'));
  expect(inspector().querySelector('.bmm-other-tools')).toBeTruthy();
  await click(inspector().querySelector('[data-view="dshContext"]'));
  expect(requests.filter(r => r.type === 'memory.dshContext')).toEqual([{ type: 'memory.dshContext', ...target }]);
});

it('keeps memory tools scoped to the selected group reply without auto-running a query', async () => {
  await mount(); await click(anchor('reply'));
  expect(inspector().querySelector('.bmm-identity')?.textContent).toContain('Bob');
  const node = inspector().querySelector('[data-cell="entry"]')!;
  await act(() => { node.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  await manage('打开日记');
  expect(requests.filter(r => r.type === 'memory.note')).toEqual([{ type: 'memory.note', companionId: 'bob', conversationId: 'room', id: noteId }]);
  expect(host.textContent).toContain('Full menu entry');
  expect(requests.some(r => r.type === 'memory.catalog' && r.allConversations)).toBe(false);
  await back(); await manage('召回试查');
  expect(host.querySelector<HTMLTextAreaElement>('.bot-memory-workspace textarea')?.value).toBe(query);
  expect(requests.some(r => r.type === 'memory.recall')).toBe(false);
  expect(host.querySelector('.bot-memory-workspace [aria-label="伙伴"] option[value="alice"]')).toBeNull();
  await back(); await manage('语义校准');
  expect(host.querySelector<HTMLInputElement>('[aria-label="诊断问题"]')?.value).toBe(query);
  expect(requests.filter(r => r.type === 'memory.riverFix')).toEqual([{ type: 'memory.riverFix', conversationId: 'room', companionId: 'bob', input: { command: 'Status' } }]);
  await back(); await manage('整理与梦境');
  expect(requests.some(r => r.type === 'memory.maintenance.list' && r.companionId === 'bob' && r.conversationId === 'room')).toBe(true);
  await back();
  expect(inspector().querySelector('.bmm-identity')?.textContent).toContain('Bob');
  await manage('日记目录'); await back();
  expect(inspector().querySelector('.bmm-identity')?.textContent).toContain('Bob');
  await act(() => { for (const notify of events) notify({ type: 'data-cleared', companionId: 'bob' }); });
  expect(inspector()).toBeNull();
});

it('retires the dialog when the selected chat changes, including in English', async () => {
  await mount(group, 'en');
  expect(anchor('reply')?.getAttribute('aria-label')).toBe('View memory');
  await click(anchor('reply'));
  expect(host.querySelector('[aria-label="Message memory"]')).toBeTruthy();
  await click([...host.querySelectorAll<HTMLButtonElement>('.bot-conversation')].find(b => b.querySelector('strong')?.textContent === 'Alice') ?? null);
  expect(host.querySelector('[aria-label="Message memory"]')).toBeNull();
  expect(anchor('other')).toBeTruthy();
  expect(requests.filter(r => r.type === 'memory.graph')).toHaveLength(1);
});

it('opens daily experiences from a submitted request only in the matching private chat', async () => {
  const turn: BotMemoryGraph = { ...graph, nodes: [graph.nodes[0]!, { id:'request', kind:'recent', title:'申请整理', seq:1,
    operation:'organize', tool:'memory_experience', feedback:'requested', status:'ok', count:1 }],
    edges:[{ from:'turn', to:'request', kind:'queried' }] };
  await mount(group, 'zh-CN', undefined, turn);
  const inspect = async (id: string) => {
    await click(anchor(id));
    await click(inspector().querySelector('[data-view="timeline"]'));
    await click(inspector().querySelector('[data-step="request"]'));
  };
  await inspect('reply');
  expect(inspector().textContent).not.toContain('查看日常经历');
  await click(inspector().querySelector('[aria-label="关闭消息记忆"]'));
  await click([...host.querySelectorAll<HTMLButtonElement>('.bot-conversation')].find(b => b.querySelector('strong')?.textContent === 'Alice') ?? null);
  await inspect('other');
  expect(requests.some(r => r.type.startsWith('presence.learning.'))).toBe(false);
  await manage('查看日常经历');
  expect(host.querySelector('section[aria-label="日常经历"]')).toBeTruthy();
  expect(requests).toContainEqual(expect.objectContaining({
    type:'presence.learning.days', conversationId:direct.id, companionId:'alice',
  }));
  await back();
  expect(inspector()).toBeTruthy();
});

it('hides inspection in a group the user can only observe', async () => {
  await mount({ ...group, memberIds: ['alice', 'bob'], userRole: 'observer' });
  expect(host.querySelector('.bot-message-memory-open')).toBeNull();
});
