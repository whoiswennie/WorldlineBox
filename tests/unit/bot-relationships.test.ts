import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { BotStore } from '../../src/main/companion-bot/store';
import { personaFeedbackGuide } from '../../src/main/companion-bot/persona-growth';
import { botRequestSchema } from '../../src/shared/companion-bot';

const stores = new Set<BotStore>();
afterEach(() => {
  for (const db of stores) db.close();
  stores.clear();
});

function setup(file = ':memory:') {
  const store = new BotStore(file);
  stores.add(store);
  for (const [id, name] of Object.entries({ a: '海风', b: '松雨', c: '林深' }))
    store.createCompanion({ id, name, persona: '习惯先倾听。' });
  const direct = store.openDirect('a'),
    peer = store.openPeer('a', 'b'),
    branch = store.growth.ensure('a');
  const ask = (content: string) => store.enqueue({ conversationId: direct.id, senderId: 'user', content }).events[0]!;
  const receive = (content: string) =>
    store.enqueue({ conversationId: peer.id, source: 'companion', senderId: 'b', content }).events[0]!;
  const render = (domain = direct.securityDomainId) => store.growth.render('a', branch.id, domain);
  return { store, ask, receive, render, direct, peer, branch };
}
const proposal = {
  operation: 'set',
  targetId: 'b',
  quote: '长期搭档',
  expected: 0,
  kind: 'teammate',
  stance: 'collaborate',
};

it('keeps user-owned groups through restart, with one membership, atomic validation and no implicit friendship', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wlb-contacts-')),
    file = path.join(dir, 'bot.sqlite');
  try {
    const { store, render, peer, receive } = setup(file);
    const contacts = store.contacts;
    expect(contacts.list().map((g) => g.name)).toEqual(['特别关心', '家人', '好友']);
    const family = contacts.list()[1]!;
    contacts.change({ type: 'contacts.move', companionId: 'a', groupId: family.id });
    expect(render()).toContain('家人');
    expect(render(peer.securityDomainId)).not.toContain('家人');
    expect(store.relationships.page('a').current).toHaveLength(0);
    contacts.change({ type: 'contacts.create', companionId: 'a', name: '  Book Club  ' });
    expect(contacts.list()[1]?.companionIds).toEqual([]);
    expect(() => contacts.change({ type: 'contacts.create', name: 'Ｂook club', companionId: 'b' })).toThrow('同名');
    expect(() => contacts.change({ type: 'contacts.move', companionId: 'a', groupId: 'missing' })).toThrow();
    expect(() => contacts.change({ type: 'contacts.create', name: '孤立', companionId: 'unknown' })).toThrow();
    expect(contacts.list()).toHaveLength(4);
    for (const name of ['未分组', ' ', 'A\nB', 'a'.repeat(25), 'Ungrouped', 'a\u202eb'])
      expect(botRequestSchema.safeParse({ type: 'contacts.create', name }).success).toBe(false);
    expect(render()).toContain('Book Club');
    const book = contacts.list().at(-1)!;
    contacts.change({ type: 'contacts.rename', id: book.id, name: '读书搭子' });
    expect(render()).toContain('读书搭子');
    expect(render()).not.toContain('Book Club');
    store.relationships.tool(receive('我们做长期搭档吧'), proposal);
    contacts.change({ type: 'contacts.delete', id: family.id });
    store.close();
    stores.delete(store);
    const reopened = new BotStore(file);
    stores.add(reopened);
    expect(reopened.contacts.list().map((g) => g.name)).toEqual(['特别关心', '好友', '读书搭子']);
    expect(reopened.relationships.page('a')).toMatchObject({
      group: { name: '读书搭子' },
      current: [{ targetId: 'b', kind: 'teammate' }],
    });
    reopened.contacts.change({ type: 'contacts.delete', id: book.id });
    expect(reopened.relationships.page('a').group).toBeUndefined();
    expect(reopened.relationships.page('a').current).toHaveLength(1);
    expect(reopened.getCompanion('a')).toBeDefined();
    expect(reopened.getConversation(peer.id)).toBeDefined();
  } finally {
    for (const store of stores) store.close();
    stores.clear();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('keeps directed, scoped changes apart from memories, the reciprocal view and general traits', () => {
  const { store, ask, receive, render, branch, peer } = setup();
  const { relationships: r } = store;
  const first = receive('只在这里说的秘密。我们做长期搭档吧');
  const userTurn = ask('以后请把我当成家人');
  const group = store.createGroup({ title: '读书会', memberIds: ['a', 'c'] });
  store.contacts.change({ type: 'contacts.create', name: '我的特别分组', companionId: 'a' });
  expect(() => r.tool(first, { ...proposal, quote: '伪造内容' })).toThrow();
  expect(() => r.tool(first, { ...proposal, targetId: 'c' })).toThrow();
  expect(() => r.tool(first, { ...proposal, targetId: 'user' })).toThrow();
  expect(() => r.tool(first, { ...proposal, companionId: 'b' })).toThrow();
  expect(() => r.tool(first, { ...proposal, targetId: 'a' })).toThrow();
  expect(() => r.tool(first, { ...proposal, kind: '爱吃蛋糕' })).toThrow();
  expect(() => r.tool(receive('这局我们是长期搭档'), proposal)).toThrow('临时扮演');
  expect(r.tool(first, proposal)).toMatchObject({ changed: true });
  const initial = r.page('a').current[0]!;
  expect(r.page('b').current).toEqual([]);
  expect(store.growth.page('a').directions).toEqual([]);
  expect(
    r.tool(userTurn, { ...proposal, quote: '把我当成家人', kind: 'family', stance: 'support', targetId: 'user' }),
  ).toMatchObject({ changed: true });
  expect(render()).toContain('家人 · 主动关心');
  expect(render()).toContain('松雨');
  expect(render(peer.securityDomainId)).toContain('平等协作');
  expect(render(peer.securityDomainId)).not.toMatch(/秘密|家人|我的特别分组/);
  expect(render(group.securityDomainId)).toBe(branch.seed);
  expect(r.tool(first, { operation: 'list' })).toMatchObject({ items: [{ version: initial.id, targetId: 'b' }] });
  expect(JSON.stringify(r.tool(first, { operation: 'history', targetId: 'b' }))).not.toMatch(/秘密|我的特别分组|来信/);
  expect(() => r.tool(first, { operation: 'list', targetId: 'user' })).toThrow();
  expect(() => r.tool(userTurn, { ...proposal, targetId: 'c', quote: '把我当成家人' })).toThrow();
  const second = ask('请把松雨当成朋友，我们约定坦诚相待。');
  const change = { ...proposal, quote: '松雨当成朋友', kind: 'friend', stance: 'candid' };
  expect(() => r.tool(second, change)).toThrow('已经变化');
  r.tool(second, { ...change, expected: initial.id });
  const current = r.page('a').current[0]!;
  expect(render(peer.securityDomainId)).toContain('坦诚相待');
  expect(() => r.undo('b', branch.id, current.id)).toThrow();
  expect(() => r.undo('a', branch.id, initial.id)).toThrow();
  const release = receive('我们先放下之前的关系');
  r.tool(release, { operation: 'release', expected: current.id, quote: '放下之前的关系', targetId: 'b' });
  expect(render()).not.toContain('坦诚相待');
  expect(r.page('a').current).toHaveLength(1);
  r.undo('a', branch.id, r.page('a').history[0]!.id);
  expect(render()).toContain('坦诚相待');
  store.withdrawSources('a', peer.securityDomainId, [first.sourceMessageRecordId]);
  expect(r.page('a').current.map((row) => row.targetId)).toEqual(['user']);
  expect(r.page('a').history.map((row) => row.targetId)).toEqual(['user']);
  expect(() => r.tool(first, proposal)).toThrow('撤回');
});

it('uses the bound persona, live target names and refuses stale sessions', () => {
  const { store, ask, receive, render } = setup();
  const turn = receive('长期搭档');
  store.relationships.tool(turn, proposal);
  store.updateCompanion('b', { name: '枫叶' });
  expect(render()).toContain('枫叶');
  const old = ask('请把我当朋友');
  store.savePersonaTemplate('a', { name: '新副本', prompt: '直来直去。', activate: true });
  expect(store.relationships.page('a').current).toHaveLength(0);
  expect(() => store.relationships.tool(old, { operation: 'list' })).toThrow('角色卡');
  store.activatePersonaTemplate('a', 'default');
  expect(store.relationships.page('a').current[0]?.targetName).toBe('枫叶');
  const scheduled = store.enqueue({
    conversationId: turn.conversationId,
    senderId: 'b',
    source: 'companion',
    content: '长期搭档',
  }).events[0]!;
  expect(() => store.relationships.tool({ ...scheduled, source: 'schedule' }, { ...proposal, expected: 1 })).toThrow();
});

it('recognizes standalone relationship and value changes without swallowing everyday conversations', () => {
  const route = (content: string) => personaFeedbackGuide({ content, senderType: 'user' });
  expect(route('以后把我当成家人。')).toContain('persona_relationships');
  expect(route('请把你的世界观改成更重视合作')).toContain('persona_grow');
  expect(route('请你调整自己的价值观，把诚实放在效率前面')).toContain('persona_grow');
  expect(route('这次游戏里我们就是搭档')).toBeUndefined();
  expect(route('我和朋友今天去逛公园')).toBeUndefined();
  expect(route('请把我当成家人。明天带上那本书。')).toBeUndefined();
});

it('migrates only unassigned local companions to Friends once and keeps subsequent manual changes', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wlb-default-contacts-'));
  const file = path.join(dir, 'bot.sqlite');
  try {
    const {store, render} = setup(file);
    expect(store.contacts.list()[2]?.companionIds).toEqual(expect.arrayContaining(['a', 'b']));
    expect(render()).not.toContain('用户把你归入');
    store.contacts.change({type: 'contacts.create', companionId: 'a', name: '协作伙伴'});
    store.contacts.change({type: 'contacts.move', companionId: 'b', groupId: null});
    store.taskTransaction(sql => sql.prepare("DELETE FROM bot_metadata WHERE key='contacts-default-group'").run());
    store.close();
    stores.delete(store);
    const upgraded = new BotStore(file);
    stores.add(upgraded);
    expect(upgraded.relationships.page('a').group?.name).toBe('协作伙伴');
    expect(upgraded.relationships.page('b').group?.name).toBe('好友');
    upgraded.contacts.change({type: 'contacts.move', companionId: 'b', groupId: null});
    upgraded.close();
    stores.delete(upgraded);
    const reopened = new BotStore(file);
    stores.add(reopened);
    expect(reopened.relationships.page('b').group).toBeUndefined();
    reopened.createCompanion({id:'d', name:'新伙伴', persona:'校对文字。'});
    expect(reopened.relationships.page('d').group?.name).toBe('好友');
  } finally {
    for (const store of stores) store.close();
    stores.clear();
    rmSync(dir, {recursive:true, force:true});
  }
});
