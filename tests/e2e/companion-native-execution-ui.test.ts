import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import type { BotExecution, WorldlineBoxBotApi } from '../../src/shared/companion-bot';
import type { WorldlineBoxBotMediaApi } from '../../src/shared/companion-bot-media';
import { electronLaunchEnv, resolveElectronLaunchOptions } from './electron-test-helpers';

// eslint-disable-next-line no-empty-pattern -- The desktop app owns the page.
test('native execution bubbles preserve chat, group and peer UI with a single information sidebar control', async ({}, testInfo) => {
  test.setTimeout(120_000);
  testInfo.annotations.push({ type: 'native-execution-ui', description: 'Real Electron IPC and renderer, isolated profile, synthetic native execution events. No model inference or DSH execution claim.' });
  const profile = await mkdtemp(path.join(tmpdir(), 'wlb-native-chat-ui-'));
  if (path.dirname(path.resolve(profile)) !== path.resolve(tmpdir()) || !path.basename(profile).startsWith('wlb-native-chat-ui-')) throw Error('Unexpected fixture profile');
  const application = await electron.launch({ ...resolveElectronLaunchOptions(), env: electronLaunchEnv({ ...process.env,
    WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_PERF_OFFSCREEN: '1', WORLDLINEBOX_E2E_USER_DATA_PATH: profile, WORLDLINEBOX_E2E_LOCALE: 'zh-CN' }) });
  try {
    const page = await application.firstWindow();
    await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1760, 1000));
    const open = async () => {
      await page.locator('[data-application-module="companions"]').click();
      const dismiss = page.getByRole('button', { name: '稍后设置', exact: true });
      await expect(dismiss.or(page.locator('.bot-peer-observer-dock'))).toBeVisible(); if (await dismiss.isVisible()) await dismiss.click();
    };
    await open(); await expect(page.locator('.bot-chat-header h2')).toHaveText('大肥鱼');
    const context = await page.evaluate(async () => {
      const bridge = Reflect.get(window, 'worldlinebox') as { companionBot: WorldlineBoxBotApi; companionBotMedia: WorldlineBoxBotMediaApi };
      const state = await bridge.companionBot.request({ type: 'state' }), conversationId = state.snapshot!.conversations[0]!.id;
      const packs = await bridge.companionBotMedia.request({ type: 'packs.list', conversationId });
      const stickers = await bridge.companionBotMedia.request({ type: 'stickers.list', conversationId, packId: packs.packs![0]!.id });
      return { conversationId, sticker: stickers.media![0]! };
    });
    const running: BotExecution = { sessionId: 'native-fresh-message-session', status: 'running', phase: 'using-tool', steps: [
      { id: '1', type: 'session_created', summary: '在伙伴工作区开启新会话', at: '2026-11-09T07:00:00Z' },
      { id: 'loop-1', type: 'status', summary: '开始第 1 步处理', at: '2026-11-09T07:00:01Z' },
      { id: 'reason-1', type: 'reasoning', text: '先阅读', at: '2026-11-09T07:00:01Z' },
      { id: 'reason-2', type: 'reasoning', text: '工作区里的资料，', at: '2026-11-09T07:00:01Z' },
      { id: 'reason-3', type: 'reasoning', text: '再根据实际内容整理要点。', at: '2026-11-09T07:00:01Z' },
      { id: '2', type: 'tool_call', summary: '正在读取工作区资料', toolName: 'read_file', text: '读取：项目说明.md', at: '2026-11-09T07:00:01Z' },
    ] };
    const seed = async (execution: BotExecution, content: string, status: 'running' | 'sent') => application.evaluate(({ app }, fixture) => {
      const paths = process.getBuiltinModule('node:path'), { createRequire } = process.getBuiltinModule('node:module');
      if (paths.resolve(app.getPath('userData')) !== paths.resolve(fixture.profile)) throw Error('Fixture cannot write a real profile');
      const require = createRequire(paths.join(app.getAppPath(), 'package.json'));
      const Database = require('better-sqlite3') as { new(filename: string): { prepare(sql: string): { run(...args: unknown[]): unknown }; close(): void } };
      const db = new Database(paths.join(fixture.profile, 'companion-bot-v2', 'bot.sqlite'));
      try {
        const insert = db.prepare('INSERT INTO bot_messages(id,event_id,conversation_id,sender_id,sender_name,sender_type,content,status,kind,correlation_id,created_at,attachments_json) VALUES(?,?,?,?,?,?,?,?,\'message\',?,?,?) ON CONFLICT(id) DO UPDATE SET content=excluded.content,status=excluded.status');
        insert.run('native-ui-user', 'native-user-event', fixture.conversationId, 'user', '我', 'user', '请读一下工作区资料，整理重点。', 'sent', 'native-fixture', '2026-11-09T07:00:00Z', '[]');
        insert.run('native-ui-reply', 'native-reply-event', fixture.conversationId, 'builtin-dafeiyu', '大肥鱼', 'companion', fixture.content, fixture.status, 'native-fixture', '2026-11-09T07:00:01Z', JSON.stringify([fixture.sticker]));
        if (fixture.status === 'sent') {
          const part = db.prepare('INSERT INTO bot_reply_parts(message_id,event_id,conversation_id,id,sequence,payload_json) VALUES(?,?,?,?,?,?)');
          for (const [sequence,text] of ['我已找到项目说明。',fixture.content].entries()) {
            const id = 'part-' + sequence;
            part.run('native-ui-reply','native-reply-event',fixture.conversationId,id,sequence,JSON.stringify({id,sequence,kind:'text',text}));
          }
          const add = db.prepare('INSERT INTO bot_turn_events(message_id,kind,id,payload_json) VALUES(?,?,?,?)');
          const events = [
            {kind:'part',id:'part-0'}, {kind:'approval',id:'allow',tool:'read_file'}, {kind:'decision',id:'allow',outcome:'allowed'},
            {kind:'question',id:'q',text:'需要列出重点吗？'}, {kind:'answer',id:'q',text:'需要。'}, {kind:'part',id:'part-1'},
          ];
          for (const [index,item] of events.entries()) add.run('native-ui-reply',item.kind,item.id,JSON.stringify({
            ...item,at:'2026-11-09T07:00:0'+(index+2)+'Z',afterSequence:2,
          }));
        }
        db.prepare('INSERT INTO bot_metadata(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('execution:native-ui-reply', JSON.stringify(fixture.execution));
      } finally { db.close(); }
    }, { profile, ...context, execution, content, status });
    const evidence = path.resolve('artifacts/dsh-native-refactor/ui'); await mkdir(evidence, { recursive: true });
    const capture = async (name: string) => {
      const filename = testInfo.outputPath(name); await page.screenshot({ path: filename, fullPage: true });
      await copyFile(filename, path.join(evidence, name)); await testInfo.attach(name, { path: filename, contentType: 'image/png' });
    };
    await seed(running, '', 'running'); await page.reload(); await open();
    const bubble = page.locator('[data-bot-message="native-ui-reply"]');
    await expect(bubble.locator('.bot-message-bubble .bot-execution')).toHaveCount(0);
    await expect(bubble.locator('.bot-execution-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect(bubble.locator('.bot-execution-contents')).toBeHidden();
    await capture('native-chat-running-compact.png');
    await bubble.locator('.bot-execution-toggle').click();
    await expect(bubble.locator('.bot-trace-flow')).toContainText('读取文件');
    await expect(bubble.locator('.bot-execution')).not.toContainText('第 1 步');
    await bubble.locator('.bot-trace-open').click();
    await page.locator('.bot-trace-list button').filter({ hasText: '思考' }).click();
    await expect(page.locator('.bot-trace-inspector pre')).toHaveText('先阅读工作区里的资料，再根据实际内容整理要点。');
    await page.keyboard.press('Escape');
    await expect(page.locator('.bot-trace-dialog')).toHaveCount(0);
    await expect(page.locator('.bot-chat-tasks,.bot-chat-header .bot-context-toggle')).toHaveCount(0);
    await expect(page.locator('.bot-chat-context')).toBeVisible();
    await expect(bubble.locator('.is-sticker img')).toBeVisible();
    await capture('native-chat-running.png');
    await seed({ ...running, status: 'succeeded' }, '**资料已经整理好了。**\n\n伙伴工作区中保留本次结果。', 'sent');
    await page.reload(); await open();
    await expect(bubble.locator('.bot-execution-toggle')).toHaveCount(0);
    await expect(bubble.locator('.bot-message-text strong')).toHaveText('资料已经整理好了。');
    expect(await page.locator('.bot-transcript article').evaluateAll(rows => rows.map(row => row.getAttribute('data-bot-turn') ?? row.getAttribute('data-bot-message'))))
      .toEqual(['native-ui-user','progress','approval','question','answer','native-ui-reply']);
    await expect(page.locator('[data-bot-turn="approval"]')).toContainText('已允许');
    await expect(page.locator('[data-bot-turn="question"] button, [data-bot-turn="approval"] button')).toHaveCount(0);
    await expect(page.locator('[data-bot-turn="answer"] .bot-message-text')).toHaveText('需要。');
    await capture('native-chat-completed.png');
    await bubble.getByRole('button', { name: '查看执行过程', exact: true }).click();
    const assertClearance = async () => {
      await expect.poll(() => bubble.evaluate(row => {
        const actions = row.querySelector('.bot-message-actions')!, panel = row.querySelector('.bot-execution')!;
        return actions.getBoundingClientRect().bottom < panel.getBoundingClientRect().top
          && [...actions.querySelectorAll('button')].every(button => {
            const rect = button.getBoundingClientRect();
            return button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.bottom - 1));
          });
      })).toBe(true);
    };
    await assertClearance();
    await application.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]!.setSize(1200,850));
    await assertClearance();
    expect(await bubble.locator('.bot-message-bubble').evaluate(element=>element.scrollWidth<=element.clientWidth+1)).toBe(true);
    await capture('native-process-narrow.png');
    await application.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]!.setSize(1760,1000));
    await page.getByRole('button', { name: '收起聊天信息', exact: true }).click();
    await expect(page.getByRole('button', { name: '展开聊天信息', exact: true })).toHaveCount(1);
    await page.getByRole('button', { name: '展开聊天信息', exact: true }).click(); await expect(page.locator('.bot-chat-context')).toBeVisible();
    await page.locator('.bot-sidebar').getByRole('button', { name: '添加', exact: true }).click();
    await page.getByRole('menuitem', { name: '新群聊', exact: true }).click();
    const group = page.getByRole('dialog', { name: '新群聊', exact: true });
    await group.getByLabel('聊天名称', { exact: true }).fill('原生会话测试群');
    await group.getByLabel('大肥鱼', { exact: true }).check(); await group.getByLabel('Claude', { exact: true }).check();
    await group.getByRole('button', { name: '创建', exact: true }).click(); await expect(page.locator('.bot-chat-header h2')).toHaveText('原生会话测试群');
    await expect(page.locator('.bot-group-members-trigger')).toContainText('3 位成员');
    await expect(page.locator('.bot-group-overview')).toBeVisible(); await capture('native-group-chat.png');
    const toggle = (name:string) => page.getByRole('button',{name,exact:true});
    const mainWindow = await application.browserWindow(page);
    for (const width of [1300,1050]) {
      await mainWindow.evaluate((win,w)=>{ win.unmaximize(); win.setContentSize(w,850); },width);
      await expect.poll(()=>page.evaluate(()=>matchMedia('(max-width: 1150px)').matches)).toBe(width===1050);
      if (width===1050) await toggle('展开聊天信息').click();
      await expect(page.locator('.bot-group-overview')).toBeVisible();
      await expect(page.locator('.bot-chat-context').getByRole('button',{name:'管理群成员'})).toBeVisible();
      await toggle('收起聊天信息').click();
      await toggle('展开聊天信息').click();
      await expect(page.locator('.bot-group-members-overview')).toBeVisible();
    }
    await application.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]!.setSize(1760,1000));
    const peer = await page.evaluate(() => (Reflect.get(window, 'worldlinebox') as { companionBot: WorldlineBoxBotApi }).companionBot.request({ type: 'conversation.peer.open', memberIds: ['builtin-dafeiyu', 'claude'] }));
    await application.evaluate(({ app }, fixture) => {
      const paths = process.getBuiltinModule('node:path'), { createRequire } = process.getBuiltinModule('node:module');
      if (paths.resolve(app.getPath('userData')) !== paths.resolve(fixture.profile)) throw Error('Peer fixture cannot write real profile');
      const Database = createRequire(paths.join(app.getAppPath(), 'package.json'))('better-sqlite3') as { new(filename: string): { prepare(sql: string): { run(...args: unknown[]): unknown }; close(): void } };
      const db = new Database(paths.join(fixture.profile, 'companion-bot-v2', 'bot.sqlite'));
      try { db.prepare("INSERT INTO bot_messages(id,event_id,conversation_id,sender_id,sender_name,sender_type,content,status,kind,correlation_id,created_at) VALUES(?,?,?,'claude','Claude','companion','我来核对这份资料。','sent','message','native-peer-ui',?)").run('native-peer-message','native-peer-event',fixture.conversationId,'2026-11-09T07:01:00Z'); } finally { db.close(); }
    }, { profile, conversationId: peer.conversationId! });
    expect(peer.ok).toBe(true); await page.reload(); await open();
    await page.locator('.bot-sidebar .bot-conversation').filter({ hasText: '大肥鱼 × Claude' }).click();
    await expect(page.locator('.bot-peer-observer-dock')).toBeVisible();
    await expect(page.locator('.bot-composer,.bot-chat-tasks')).toHaveCount(0); await capture('native-peer-observer.png');
    await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1200, 850)); await page.reload(); await open();
    expect(await page.locator('.bot-main').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await capture('native-chat-narrow.png');
  } finally { await application.close(); await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
});
