import { expect, it } from 'vitest';
import { botToolsForApps } from '../../src/main/companion-bot/tools';
import { nativeServiceFixture, waitNative } from '../fixtures/bot-native-service';

it('keeps work orchestration inside the optional box app', () => {
  expect(botToolsForApps([]).some(tool => tool.name === 'companion_work')).toBe(false);
  expect(botToolsForApps(['box']).some(tool => tool.name === 'companion_work')).toBe(true);
});

it('rejects direct work requests while the box app is closed', async () => {
  const fixture = await nativeServiceFixture(async () => '普通回复');
  try {
    const person = fixture.service.store.createCompanion({ id:'work-closed-owner', name:'未开盒子', persona:'负责安排工作' });
    const conversationId = fixture.service.store.openDirect(person.id).id;
    await expect(fixture.service.handle({type:'work.options',conversationId})).rejects.toThrow('盒子应用');
  } finally { await fixture.close(); }
});

it('puts the orchestration tool into a normal direct-chat turn', async () => {
  const fixture = await nativeServiceFixture(async () => '普通回复');
  try {
    const person = fixture.service.store.createCompanion({ id:'work-tool-owner', name:'工作工具伙伴', persona:'负责安排工作' });
    const conversationId = fixture.service.store.openDirect(person.id).id;
    await fixture.service.handle({ type:'app.connect', conversationId, appId:'box' });
    await fixture.service.handle({ type:'message.send', conversationId, content:'请让 Codex 检查这个项目', requestId:'work-tool-turn' });
    await waitNative(() => fixture.calls.length > 0);
    expect(fixture.calls[0]!.workerTools?.some(tool => tool.name === 'companion_work')).toBe(true);
    expect(fixture.calls[0]!.system).toContain('不要用 shell');
  } finally { await fixture.close(); }
});
