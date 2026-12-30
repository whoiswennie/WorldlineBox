import { expect, it } from 'vitest';
import { botClock, botLocalTimestamp, buildNativeBotContext } from '../../src/main/companion-bot/context';
import type { BotCompanion, BotEvent } from '../../src/main/companion-bot/types';
import { botToolsForApps } from '../../src/main/companion-bot/tools';
import { guideTool, readGuide } from '../../src/main/companion-bot/capability-guide';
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
it('marks the current task and topic so older native work cannot replace the request', () => {
  const context = buildNativeBotContext({ companion, event, conversation, companions: [companion], files: [], topic: { id: 'topic-current', title: '当前 SVG 任务' } });
  expect(context.system).toContain('【当前任务边界】');
  expect(context.system).toContain('当前请求原文：当前问题');
  const body = JSON.parse(context.prompt);
  expect(body.taskBoundary).toEqual({ messageId: 'trigger', topicId: 'topic-current', request: '当前问题' });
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

it('keeps growth and values available while deferring the manuals and unrelated people', () => {
  const self = {...companion,persona: '沉稳，认真。遇到有争议的事，我想先让对方讲完。'};
  const stranger = {...companion, id:'stranger',name:'unrelated',persona:'private history'};
  const {system, prompt} = buildNativeBotContext({companion:self, event, conversation, companions:[self,stranger], files:[]});
  expect(system).toContain(self.persona);
  expect(system).toContain('companion_guide');
  expect(system.length - self.persona.length).toBeLessThan(1000);
  expect(system).not.toMatch(/previewReceipt|companion_manage|network\.patch|persona_grow/);
  expect(prompt).not.toMatch(/unrelated|private history/);
  const plain = botToolsForApps();
  for (const topic of ['music','browser','video','assets','capture','stage','__proto__','constructor',null]) {
    expect(() => readGuide(topic,plain)).toThrow('当前话题未开放');
  }
  expect(readGuide('growth',plain).guide).toContain('persona_grow');
  for (const topic of ['box','configure','create','appearance','network','social','plugins','dsh']) expect(()=>readGuide(topic,plain)).toThrow();
  const box=botToolsForApps(['box']);
  expect(guideTool(box).description).toContain('schedule 伙伴日程与定时提醒');
  expect(readGuide('schedule',box).tools).toContain('companion_schedule');
  expect(()=>readGuide('schedule',plain)).toThrow('当前话题未开放');
  expect(guideTool(plain).description).not.toContain('schedule');
  expect(readGuide('box',box).tools).toEqual([]);
  expect(readGuide('box',box).guide).toContain('network');
  expect(readGuide('box',box).guide).not.toContain('plugins');
  expect(guideTool(box).description).not.toContain('网络与下载源');
  expect(readGuide('box',botToolsForApps(['box'],false,false,true)).guide).toContain('plugins');
  expect(readGuide('create',box).guide).toMatch(/价值.*取舍/);
  expect(readGuide('create',box).tools).toContain('companion_manage');
  expect(readGuide('social',box).tools).toContain('chat_retract_message');
});

it('allows discovery of every non-core tool and limits observation to its own material', () => {
  const tools = botToolsForApps(['box','browser','music','video','asset-manager'],true,true,true);
  const guide = tools.find(tool => tool.name === 'companion_guide')!;
  const {properties} = guide.parameters as {properties:{topic:{enum:string[]}}};
  const reachable = new Set(properties.topic.enum.flatMap(id => readGuide(id,tools).tools));
  expect(tools.map(t => t.name).filter(name => !reachable.has(name)).sort()).toEqual(['chat_ask_user','companion_apps','companion_guide','companion_work']);
  const narrow = tools.filter(t => ['chat_read_message','memory_search','agent_memory_scopes'].includes(t.name));
  const allowed = [...narrow,guideTool(narrow)];
  expect(readGuide('evidence',allowed).tools).toEqual(['chat_read_message']);
  expect(readGuide('memory',allowed).tools).toEqual(['agent_memory_scopes','memory_search']);
  for (const topic of ['organize','create','social','stage','profiles']) expect(() => readGuide(topic,allowed)).toThrow();
});
