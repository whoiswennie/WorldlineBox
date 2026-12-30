import { expect, it } from 'vitest';
import { botToolsForApps } from '../../src/main/companion-bot/tools';
import { nativeServiceFixture, waitNative } from '../fixtures/bot-native-service';

it('exposes local work orchestration without requiring the optional box app', () => {
  expect(botToolsForApps([], false, false, false, false, true).some(tool => tool.name === 'companion_work')).toBe(true);
  expect(botToolsForApps([], false, false, false, false, false).some(tool => tool.name === 'companion_work')).toBe(false);
});

it('puts the orchestration tool into a normal direct-chat turn', async () => {
  const fixture = await nativeServiceFixture(async () => '普通回复');
  try {
    const person = fixture.service.store.createCompanion({ id:'work-tool-owner', name:'工作工具伙伴', persona:'负责安排工作' });
    const conversationId = fixture.service.store.openDirect(person.id).id;
    await fixture.service.handle({ type:'message.send', conversationId, content:'请让 Codex 检查这个项目', requestId:'work-tool-turn' });
    await waitNative(() => fixture.calls.length > 0);
    expect(fixture.calls[0]!.workerTools?.some(tool => tool.name === 'companion_work')).toBe(true);
    expect(fixture.calls[0]!.system).toContain('不要用 shell');
  } finally { await fixture.close(); }
});
