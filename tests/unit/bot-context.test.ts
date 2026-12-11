import { expect, it } from 'vitest';
import { botClock, botLocalTimestamp, buildNativeBotContext } from '../../src/main/companion-bot/context';
import type { BotCompanion, BotEvent } from '../../src/main/companion-bot/types';
import { botToolsForApps } from '../../src/main/companion-bot/tools';
import { isStandaloneVoiceFeedback } from '../../src/main/companion-bot/persona-growth';
const companion: BotCompanion = { id: 'alice', name: 'Alice', persona: '沉稳，认真。', createdAt: '2026-11-02', updatedAt: '2026-11-02' };
const event: BotEvent = { id: 'e1', eventId: 'e1', companionId: 'alice', conversationId: 'c1', laneId: 'lane1', source: 'user',
  sourceInstanceId: 'desktop', sourceMessageId: 'm1', senderId: 'user', senderType: 'user', senderName: '我', audienceScopeId: 'c1', securityDomainId: 'c1',
  aclRevision: 1, sequence: 1, kind: 'message', content: '当前问题', payload: {}, correlationId: 'root', sourceMessageRecordId: 'trigger', sourceMessageSequence: 5,
  replyMessageId: 'reply', status: 'running', attempts: 1, occurredAt: '2026-11-02', receivedAt: '2026-11-02' };

const conversation = { id: 'c1', title: '聊天', kind: 'direct' as const, memberIds: ['user','alice'], audienceScopeId: 'c1', securityDomainId: 'c1', revision: 1, createdAt: '2026-11-02' };
it('distinguishes direct feedback from a quoted line, personal preferences and a request containing separate facts', () => {
  for (const content of ['我希望你可以使用活泼的、类似于二次元傲娇女孩的口气跟我说话', '你以后说话更温柔一点。', 'Please speak to me in a softer tone.'])
    expect(isStandaloneVoiceFeedback({...event,content})).toBe(true);
  for (const content of ['我喜欢活泼一点的歌。', '他对我说：“请你用活泼的语气跟我说话。”',
    '你以后说话更温柔一点。另外请记住我叫小林。', '这次请你用夸张的语气读这句台词。'])
    expect(isStandaloneVoiceFeedback({...event,content})).toBe(false);
  expect(isStandaloneVoiceFeedback({...event,senderType:'companion',content:'你以后说话更温柔一点。'})).toBe(false);
});
it('omits unselected application instructions, contexts and declarations', () => {
  const pageEvent = { ...event, payload: { browserContext: { title: 'OLD_PAGE' } } };
  const base = { companion, event: pageEvent, conversation, companions: [companion], files: [] };
  const plain = buildNativeBotContext(base);
  expect(plain.system).not.toContain('MCP'); expect(plain.system).not.toContain('browserContext');
  expect(JSON.parse(plain.prompt)).not.toHaveProperty('browserContext'); expect(JSON.parse(plain.prompt)).not.toHaveProperty('apps');
  expect(botToolsForApps().map(tool => tool.name)).not.toContain('browser'); expect(botToolsForApps().map(tool => tool.name)).not.toContain('asset_manager');
  const assets = buildNativeBotContext({ ...base, apps: ['asset-manager'] }); expect(assets.system).toContain('MCP'); expect(assets.system).not.toContain('browserContext');
  expect(botToolsForApps(['asset-manager']).map(tool => tool.name)).toContain('asset_manager'); expect(botToolsForApps(['asset-manager']).map(tool => tool.name)).not.toContain('browser');
  const browser = buildNativeBotContext({ ...base, apps: ['browser'] }); expect(JSON.parse(browser.prompt).browserContext.title).toBe('OLD_PAGE'); expect(browser.system).not.toContain('MCP');
});
it('keeps current user input, attribution and persona in a fresh native envelope', () => {
  const profile = { kind: 'existing' as const, summary: '旧角色简介', work: '旧作品名' };
  const context = buildNativeBotContext({ companion: { ...companion, profile }, event, conversation, companions: [companion], files: [] });
  expect(context.system).toContain(companion.persona);
  expect(context.system).not.toContain(profile.summary);
  expect(context.system).not.toContain(profile.work);
  expect(context.system).toContain('原生 DSH Agent');
  expect(context.system).toContain('需要用户看到的文字统一写入最终正文');
  expect(context.system).toContain('caption 仅是元数据，不在聊天中展示');
  const body = JSON.parse(context.prompt);
  expect(body.message).toMatchObject({ content: '当前问题', senderId: 'user' });
  expect(body).not.toHaveProperty('memoryEvidence');
  expect(body).not.toHaveProperty('history'); expect(body).not.toHaveProperty('tasks');
});
it('formats trusted Shanghai time across a UTC date boundary without changing source timestamps', () => {
  expect(botClock(new Date('2026-11-01T16:34:00Z')).localDateTime).toBe('2026-11-02T00:34:00+08:00');
  expect(botLocalTimestamp('2026-11-02T00:34:00Z')).toBe('2026-11-02T08:34:00+08:00');
  expect(botLocalTimestamp('2026-11-02')).toBe('2026-11-02');
});
it('bounds member and character directories without exposing private personas', () => {
  const companions = Array.from({ length: 1000 }, (_, n) => ({ ...companion, id: 'actor-' + n, name: '伙伴' + n }));
  const body = JSON.parse(buildNativeBotContext({ companion, event, conversation: { ...conversation, memberIds: companions.map(a => a.id) }, companions, files: [] }).prompt);
  expect(body.room.members).toHaveLength(64); expect(body.room.memberCount).toBe(1000);
  expect(body.companionDirectory).toHaveLength(64); expect(body.companionDirectoryHasMore).toBe(true);
  expect(body.companionDirectory[0]).not.toHaveProperty('persona');
});
