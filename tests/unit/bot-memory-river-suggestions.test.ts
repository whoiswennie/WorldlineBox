import { afterEach, expect, it, vi } from 'vitest';
import { BotStore } from '../../src/main/companion-bot/store';
import { BotService } from '../../src/main/companion-bot/service';
import { reportsRecallMistake } from '../../src/main/companion-bot/memory-thread';
import type { BotEvent } from '../../src/main/companion-bot/types';
import type { BotToolCall } from '../../src/main/companion-bot/tool-server';
import type { BotMemoryScope } from '../../src/main/companion-bot/memory-service';
import { riverFixInput, type RiverFixInput, type RiverFixReport } from '../../src/shared/companion-river-fix';

const stores: BotStore[] = [];
afterEach(() => { for (const store of stores.splice(0)) store.close(); });
const proposal = { operation: 'propose_link', query: '游戏项目的音效', fromTag: '环境音', toTag: '游戏音效', weight: 1.25, reason: '两篇原文都明确它属于游戏项目。' };
const note = { id: 'a'.repeat(64), checksum: 'b'.repeat(32), indexState: 'indexed' };
function fixture() {
  const store = new BotStore(':memory:'); stores.push(store);
  for (const id of ['a','b']) store.createCompanion({ id, name: id, persona: id });
  const room = store.openDirect('a'), group = store.createGroup({ title: 'project', memberIds: ['a','b'] });
  store.enqueue({ conversationId: room.id, senderId: 'user', recipientIds: ['a'], content: '你又记错了' });
  const event = store.claim({ workerId: 'w' })!.event;
  const geometry = { pairs: 2, sampled: false, rows: [{ ...note, chunkId: 5, date: '2026-01-02', excerpt: '原文片段', tracks: [],
    edges: [{ from: '环境音', to: '游戏音效', distance: .9, axes: [{ raw: .1, live: .1, endpoint: .6 }] },
      { from: '环境音', to: '配乐', distance: .6, existing: 0 }] }] };
  const riverFix = vi.fn(async (_scope: BotMemoryScope, input: RiverFixInput): Promise<RiverFixReport> =>
    input.command === 'Geometry' ? { command: input.command, geometry } : { command: input.command, files: [] });
  const readNote = vi.fn(async () => note);
  const service = Object.create(BotService.prototype) as BotService;
  Object.assign(service, { store, options: { memory: { riverFix, readNote } }, loadTombstones: vi.fn(async () => undefined) });
  const tool = (args: Record<string, unknown>, turn = event) =>
    (service as unknown as { executeTool(e: BotEvent, call: BotToolCall, signal: AbortSignal): Promise<unknown> })
      .executeTool(turn, { eventId: turn.id, laneId: turn.laneId, callId: 'read', name: 'memory_explore', args }, new AbortController().signal);
  const request = { type: 'memory.riverFix' as const, companionId: 'a', conversationId: room.id, input: { command: 'Status' as const } };
  const status = async (conversationId = room.id) => (await service.handle({ ...request, conversationId })).memory as RiverFixReport;
  return { store, service, event, room, request, group, tool, status, readNote, riverFix, geometry };
}

it('only offers a diagnostic hint on visible feedback, respecting opt-outs', () => {
  expect(reportsRecallMistake('你又记错了霞屿的旧称')).toBe(true);
  for (const text of ['又记错了，不用查了', '别诊断，你又记错了', '发张图片【实际附件元数据：你又记错了', '早上好'])
    expect(reportsRecallMistake(text)).toBe(false);
});

it('keeps native measurements in scope and proposes a deduplicated draft without writing or publishing', async () => {
  const f = fixture();
  const preview = await f.tool({ operation: 'geometry', query: proposal.query });
  expect(preview).toMatchObject({ sampled: false, rows: [{ excerpt: '原文片段' }] });
  expect(JSON.stringify(preview)).not.toContain('axes');
  expect(await f.tool(proposal)).toMatchObject({ pending: true, duplicate: false, published: false });
  expect(await f.tool(proposal)).toMatchObject({ duplicate: true });
  expect(f.riverFix.mock.calls.map(c => c[1].command)).toEqual(['Geometry','Geometry','Geometry']);
  const { suggestions } = await f.status();
  expect(suggestions).toHaveLength(1);
  expect(suggestions![0]).toMatchObject({ text: 'Title: 伙伴建议\nLink: 环境音 → 游戏音效 [1.25]', query: proposal.query });
  expect(suggestions![0]).not.toHaveProperty('eventId');
  expect(suggestions![0]).toMatchObject({ noteId: note.id, checksum: note.checksum });
  expect(suggestions![0]?.source).toEqual({ excerpt: '原文片段', date: '2026-01-02', distance: .9 });
  expect(f.riverFix.mock.calls[1]?.[1]).toMatchObject({ command: 'Geometry', fromTag: '环境音', toTag: '游戏音效' });
  expect((await f.status(f.group.id)).suggestions).toEqual([]);
  await f.service.handle({ ...f.request, input: { command: 'Dismiss', id: suggestions![0]!.id } });
  expect((await f.status()).suggestions).toEqual([]);
});

it('requires a live measured edge and rejects injected directives, unsupported weights and administration by the model', async () => {
  const f = fixture();
  for (const change of [{ operation: 'Apply' }, { fromTag: '环境音\nLink: a' }, { toTag: '环境音→x' },
    { fromTag: '不存在' }, { toTag: '配乐' }, { weight: 2.01 }, { command: 'Write' }, { conversationId: f.group.id }]) {
    await expect(f.tool({ ...proposal, ...change })).rejects.toThrow();
  }
  await expect(f.tool({ operation: 'geometry', query: 'abc' }, { ...f.event, source: 'presence' })).rejects.toThrow();
  expect(f.riverFix.mock.calls.every(c => c[1].command === 'Geometry')).toBe(true);
  expect((await f.status()).suggestions).toEqual([]);
});

it('suppresses suggestions after a source change, withdrawal or revision change during a read', async () => {
  const f = fixture();
  await f.tool(proposal);
  f.readNote.mockResolvedValueOnce({ ...note, checksum: 'c'.repeat(32) });
  expect((await f.status()).suggestions).toEqual([]);
  f.readNote.mockImplementationOnce(async () => { f.store.clearMemoryInspections('a', f.room.securityDomainId); return note; });
  await expect(f.status()).rejects.toThrow('已变化');
  expect((await f.status()).suggestions).toEqual([]);
  await f.tool(proposal);
  f.store.withdrawSources('a', f.room.securityDomainId, [f.event.id]);
  expect((await f.status()).suggestions).toEqual([]);
  await expect(f.tool({ operation: 'geometry', query: 'abc' })).rejects.toThrow();
});

it('restricts management to active local participants and rechecks authorization across async work', async () => {
  const f = fixture();
  await expect(f.service.handle(f.request, { kind: 'mobile', id: 'm', label: 'm' })).rejects.toThrow();
  await expect(f.service.handle({ ...f.request, companionId: 'b' })).rejects.toThrow();
  await expect(f.service.handle({ ...f.request, conversationId: f.store.openPeer('a','b').id })).rejects.toThrow();
  expect(f.riverFix).not.toHaveBeenCalled();
  f.riverFix.mockImplementationOnce(async () => { f.store.clearMemoryInspections('a', f.room.securityDomainId); return { command: 'Geometry', geometry: f.geometry }; });
  await expect(f.tool(proposal)).rejects.toThrow('已变化');
  expect((await f.status()).suggestions).toEqual([]);
  const approval = { command: 'Apply', candidate: 'a'.repeat(64), generation: 0, confirm: true };
  expect(riverFixInput.safeParse(approval).success).toBe(true);
  for (const change of [{ ticket: 'x' }, { confirm: false }, { generation: -1 }, { candidate: '' }])
    expect(riverFixInput.safeParse({ ...approval, ...change }).success).toBe(false);
});

it('binds the validation receipt to the host audience and inspection revision without rotating on ordinary chat', async () => {
  const f = fixture();
  const revision = async (conversationId?: string) => {
    await f.status(conversationId);
    return (f.riverFix.mock.calls.at(-1)?.[1] as { ownerRevision?: string }).ownerRevision;
  };
  const first = await revision();
  expect(first).toMatch(/^[a-f0-9]{64}$/u);
  expect(riverFixInput.safeParse({ command: 'Status', ownerRevision: first }).success).toBe(false);
  f.store.enqueue({ conversationId: f.room.id, senderId: 'user', recipientIds: ['a'], content: '今天过得怎么样？' });
  expect(await revision()).toBe(first);
  expect(await revision(f.group.id)).not.toBe(first);
  f.store.clearMemoryInspections('a', f.room.securityDomainId);
  expect(await revision()).not.toBe(first);
});
