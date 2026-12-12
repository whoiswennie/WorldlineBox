import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron, expect, test, type Locator, type Page } from '@playwright/test';
import { DEFAULT_BOT_COMPANION_ID } from '../../src/shared/builtin-bot-companions';
import { electronLaunchEnv, resolveElectronLaunchOptions } from './electron-test-helpers';

const sources = ['direct', 'peer', 'group', 'schedule'] as const;
const reports = [
  '旧车站的钟楼修好了，明晚八点试鸣。', '江边步道新铺的木板已经开放通行。', '图书馆把夜读区开放时间延长到九点。',
  '周日的露天电影改到粮仓小剧场放映。', '公交站旁边多了一个免费修车点。', '老街花市本周六暂时搬到桥北。',
  '河口湿地拍到了今年第一群过冬的白鹭。', '巷口那家书店在征集老照片。', '青石桥的夜班渡船下周恢复。',
  '社区面包房新开了周末烘焙课。', '美术馆的版画展可以现场预约了。', '湖心公园明早举办自然观察活动。',
];
const article = [
  '我想把这篇小城夜读的稿子写得慢一点，从下班后还亮着的那几盏灯写起。',
  '晚上七点，二层靠窗的位置已经坐满了。有人戴着耳机在学外语，也有人给孩子念绘本。窗外的公交车开过去时，玻璃会跟着轻轻震一下。',
  '管理员说，最先问起能不能晚点闭馆的，是附近医院值晚班的护士。她每次过来只有半个小时，还是想找个安静的地方读两页书。',
  '后来几家店铺也加入进来。街角的面包房送来了两把旧椅子，小书店每周五把新书目录贴在入口，志愿者负责整理读者留下的便签。',
  '我们约好下周再去一次，听听夜班公交司机的故事。到时如果还有空位，就在窗边坐一会儿，顺手把今天没读完的篇章读完。',
  '末班车开走时，图书馆的灯还亮着。',
].join('\n');
const historyDays = 166, dailyRows = 72, archiveCount = historyDays * dailyRows;
const anchor = new Date();
anchor.setDate(anchor.getDate() - 1);
anchor.setHours(21, 20, 0, 0);
// The first quartet and the page boundary have equal timestamps. Only
// publication order (including the schedule's trigger) can break the ties.
const editions = reports.flatMap((news, index) => {
  const texts = index === 0 ? [
    '明晚想去老车站听听钟声。记得提醒我带上录音笔。', '我问过修钟的师傅了，可以从广场那边拍到整个钟楼。',
    '夜景那一版我来排，照片请在明天下午六点前发到群里。', '核对了车站公告，明晚八点试鸣。老站前广场免费开放。',
  ] : [index === 2 ? article : news + '这条适合放在明天的早报里吗？',
    '街坊发来一条新线索。' + news, '我已经把这条补进街区简讯了。' + news, news + '已更新周末活动清单。'];
  return sources.map((source, channel) => {
    const n = index * 4 + channel;
    const offset = n < 4 ? 0 : n >= 21 && n <= 27 ? 24 : n;
    return { source, text: texts[channel]!, at: anchor.getTime() - offset * 13 * 60_000 };
  });
});

function seedHistory(profile: string) {
  const db = new DatabaseSync(path.join(profile, 'companion-bot-v2', 'bot.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
    const owner = DEFAULT_BOT_COMPANION_ID;
    const { id: direct } = db.prepare('SELECT id FROM bot_conversations WHERE direct_key=?').get(owner) as { id: string };
    const peer = 'evening-editors', group = 'city-news';
    const stamp = anchor.toISOString();
    db.prepare("INSERT INTO bot_companions(id,name,persona,created_at,updated_at) VALUES('xia','知夏','街头摄影师',?,?)").run(stamp, stamp);
    const room = db.prepare('INSERT INTO bot_conversations(id,title,kind,scope_id,domain_id,created_at) VALUES(?,?,?,?,?,?)');
    room.run(peer, '大肥鱼和知夏', 'peer', peer, peer, stamp);
    room.run(group, '小城晚报编辑部', 'group', group, group, stamp);
    const member = db.prepare('INSERT INTO bot_members(conversation_id,member_id) VALUES(?,?)');
    for (const id of [peer, group]) { member.run(id, 'xia'); member.run(id, owner); }
    member.run(group, 'user');
    db.prepare("INSERT OR IGNORE INTO bot_lanes(id,conversation_id,companion_id,acl_revision) VALUES('news-lane',?,?,1)").run(direct, owner);
    const { id: lane } = db.prepare('SELECT id FROM bot_lanes WHERE conversation_id=? AND companion_id=?').get(direct, owner) as { id: string };
    const message = db.prepare(`INSERT INTO bot_messages(id,event_id,conversation_id,sender_id,sender_name,sender_type,content,status,kind,correlation_id,created_at)
      VALUES(?,?,?,?,?,?,?,'sent','message',?,?)`);
    const publish = db.prepare('INSERT INTO bot_history_projection(message_id,conversation_id,timestamp) VALUES(?,?,?)');
    const scheduled = db.prepare(`INSERT INTO bot_inbox(id,lane_id,conversation_id,companion_id,source,source_instance_id,source_message_id,
      sender_id,sender_type,sender_name,scope_id,domain_id,acl_revision,kind,content,payload_json,correlation_id,source_record_id,reply_message_id,
      status,attempts,occurred_at,received_at) VALUES(?,?,?,?,'schedule','companion-schedule',?,'schedule','service','日程',?,?,1,'message',
      '内部提醒指令','{"scheduleTitle":"核对街区简讯"}',?,?,?,'done',1,?,?)`);
    const post = (id: string, room: string, at: number, sender: string, text: string, event = id) => {
      const type = sender === 'user' ? 'user' : sender === 'schedule' ? 'service' : 'companion';
      const name = sender === 'user' ? '我' : sender === 'xia' ? '知夏' : sender === 'schedule' ? '日程' : '大肥鱼';
      message.run(id, event, room, sender, name, type, text, event, new Date(at).toISOString());
      publish.run(id, room, at);
    };
    for (let i = 0; i < archiveCount; i++) {
      const date = new Date(anchor);
      date.setDate(date.getDate() - historyDays + Math.floor(i / dailyRows));
      date.setHours(8, (i % dailyRows) * 10);
      post('archive-' + i, direct, date.getTime(), owner, '街区简讯第 ' + (i + 1) + ' 条。' + reports[i % reports.length]);
    }
    for (const [i, { source, text, at }] of editions.toReversed().entries()) {
      // IDs intentionally disagree with publication order in both directions.
      const id = 'news-' + (i * 13) % editions.length;
      if (source === 'schedule') {
        const date = new Date(at).toISOString(), trigger = 'request-' + i;
        post(trigger, direct, at, 'schedule', '内部提醒指令');
        post(id, direct, at, owner, text);
        scheduled.run(id, lane, direct, owner, trigger, direct, direct, id, trigger, id, date, date);
      } else if (source === 'peer') post(id, peer, at, 'xia', text);
      else if (source === 'group') post(id, group, at, owner, text);
      else post(id, direct, at, text === article ? owner : 'user', text);
    }
    db.exec('COMMIT');
  } finally { db.close(); }
}

// A minimal owned VCP ledger for the peer, with no diary in the direct chat.
// The browser goes through both IPC schemas and the physical-file verifier.
async function seedPeerDiary(profile:string) {
  const hash = (text:string,algo='sha256')=>createHash(algo).update(text).digest('hex');
  const owner=DEFAULT_BOT_COMPANION_ID, peer='evening-editors', event='experience-'+hash('late-edition');
  const base=path.join(profile,'companion-bot-v2');
  const home=path.join(base,'vcp-memory-v5',hash(JSON.stringify([owner,peer])));
  await mkdir(path.join(home,'dailynote'),{recursive:true});
  const content='知夏说，走过广场往右拐，就能拍到整个钟楼。我一直想把修好的钟拍得更大一些，听她这么说，忽然觉得留出广场也很好。明天想试着把等钟响的人也拍进去。';
  const time=anchor.getTime()+600000;
  await writeFile(path.join(home,'dailynote','clock.md'),content);
  const ledger = new DatabaseSync(path.join(home,'bot-adapter.sqlite'));
  try {
    ledger.exec(`CREATE TABLE mutations(id PRIMARY KEY,state,created_at,updated_at,note_path,content,checksum,source_event,source_root,source_messages,tags_json);
      CREATE TABLE tombstones(kind,id); CREATE TABLE metadata(key PRIMARY KEY,value);
      CREATE TABLE managed_operations(operation_id,state); CREATE TABLE managed_operation_sources(operation_id,note_id);
      CREATE TABLE mutation_sources(kind,id,note_id);
      INSERT INTO metadata VALUES('presence-observation-isolation-v1',1)`);
    ledger.prepare("INSERT INTO mutations VALUES(?,'indexed',?,?,'clock.md',?,?,?,?,'[]',?)")
      .run(hash(event),new Date(time).toISOString(),new Date(time).toISOString(),content,hash(content,'md5'),event,event,JSON.stringify(['日常手记']));
  } finally { ledger.close(); }
  const db=new DatabaseSync(path.join(base,'bot.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout=5000');
    db.prepare(`INSERT INTO bot_experience_journals(id,companion_id,conversation_id,domain,day,status,updated_at,path,revision,retry_at)
      VALUES(?,?,?,?,date(?/1000,'unixepoch','localtime'),'indexed',?,'edition',1,0)`).run(event,owner,peer,peer,time,time);
    db.prepare(`INSERT OR IGNORE INTO bot_experience_events(companion_id,conversation_id,domain,day,at,event_id)
      SELECT companion_id,conversation_id,domain_id,date('now','localtime'),?,id FROM bot_inbox WHERE source='schedule' LIMIT 1`).run(Date.now());
    const audience=hash(JSON.stringify([owner,peer,peer])), due=Date.now()+90*60000;
    db.prepare(`INSERT INTO bot_maintenance_settings(owner_key,domain_key,scope_json,settings_json,next_due,last_activity,
      dirty,dream_planned,dream_ready_at,idle_organize_version) VALUES(?,?,?,?,?,?,1,0,?,0)`)
      .run(audience,hash(JSON.stringify([owner,peer])),JSON.stringify({companionId:owner,conversationId:peer,securityDomainId:peer}),
        JSON.stringify({enabled:true}),due,Date.now(),due);
    const maturity = Math.ceil((time + 30 * 86400000) / 3600000) * 3600000;
    db.prepare("INSERT INTO bot_maintenance_maturity VALUES(?,?,?)").run(audience,maturity,maturity);
  } finally { db.close(); }
  return content;
}

// Inject a review in this isolated profile. The sidebar, navigation and
// rejection still go through the regular renderer and IPC boundary.
function seedReview(profile:string, group=false) {
  const db=new DatabaseSync(path.join(profile,'companion-bot-v2','bot.sqlite'));
  const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
  try {
    db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
    const companionId=group?'xia':DEFAULT_BOT_COMPANION_ID;
    const {id:conversationId,domain_id:securityDomainId}=group ? {id:'city-news',domain_id:'city-news'}
      : db.prepare('SELECT id,domain_id FROM bot_conversations WHERE direct_key=?')
      .get(companionId) as {id:string;domain_id:string};
    const owner=hash([companionId,securityDomainId,conversationId]),domain=hash([companionId,securityDomainId]);
    const scope={companionId,conversationId,securityDomainId};
    const createdAt=new Date().toISOString(),source=hash('clock'+owner),job='maintenance-'+hash('proposal'+owner);
    const content='广场的钟声比预想的更清楚。';
    const candidate={id:'candidate-clock',type:'archive',sourceIds:[source],content:'',tags:[],reason:group?'复核编辑部的钟楼选题':'检查这条钟声记录是否重复',
      uncertainties:[],quotes:[{sourceId:source,text:content}]};
    const plan={format:'worldlinebox-memory-maintenance-v2',operationId:job,scope,kind:'dream',contextEpoch:1,sourceRevision:'0',
      responseFormat:'plan',createdAt,scan:{examined:1,selected:1,deferred:[]},sources:[{id:source,checksum:'a'.repeat(32),
        createdAt,content,tags:[],sourceMessageIds:[]}],retrieval:{engine:'DreamWaveEngine',result:{}},
      narrative:'我又听到了广场的钟声。',candidates:[candidate]};
    db.prepare(`INSERT OR IGNORE INTO bot_maintenance_settings(owner_key,domain_key,scope_json,settings_json,next_due,last_activity,dirty)
      VALUES(?,?,?,?,?,?,0)`).run(owner,domain,JSON.stringify(scope),JSON.stringify({enabled:true}),Date.now()+86400000,Date.now());
    db.prepare(`INSERT INTO bot_maintenance_jobs(id,owner_key,domain_key,scope_json,kind,status,phase,automatic,source_version,
      created_at,updated_at,plan_json,metrics_json,narrative) VALUES(?,?,?,?,'dream','review','pending_review',0,0,?,?,?,?,?)`)
      .run(job,owner,domain,JSON.stringify(scope),createdAt,createdAt,JSON.stringify({...plan,id:hash(plan)}),
        JSON.stringify({examined:1,selected:1,candidates:1,applied:0,rejected:0}),plan.narrative);
    db.prepare(`INSERT INTO bot_maintenance_candidates(job_id,id,position,status,revision,candidate_json,updated_at)
      VALUES(?,?,0,'pending',?,?,?)`).run(job,candidate.id,hash(candidate),JSON.stringify(candidate),createdAt);
    db.exec('COMMIT');
  } finally { db.close(); }
}

// Measure from the real input event through the first paint opportunity after
// the expected page appears. This excludes Playwright's locator wait time.
async function measure(page: Page, button: Locator, sample: string, text: string) {
  await button.evaluate((node, { sample, text }) => node.addEventListener('click', () => {
    const start = performance.now();
    const done = () => {
      const rows = document.querySelectorAll('.bot-observations .bot-observation-item');
      if (rows.length === 24 && rows[0]?.textContent?.includes(text)) {
        requestAnimationFrame(() => requestAnimationFrame(() => performance.measure(sample, { start })));
      } else if (performance.now() - start < 15_000) requestAnimationFrame(done);
    };
    done();
  }, { capture: true, once: true }), { sample, text });
  await button.click();
  const elapsed = await page.waitForFunction(key => performance.getEntriesByName(key).at(-1)?.duration, sample, { timeout: 16_000 });
  return Math.round(await elapsed.jsonValue() as number);
}

test('daily experiences preserve publication order across sources and page boundaries for a large history', async () => {
  test.setTimeout(120_000);
  const profile = await mkdtemp(path.join(tmpdir(), 'wlb-news-timeline-'));
  if (path.dirname(profile) !== path.resolve(tmpdir()) || !path.basename(profile).startsWith('wlb-news-timeline-')) throw Error('Unexpected test root');
  const app = await electron.launch({ ...resolveElectronLaunchOptions(), env: electronLaunchEnv({
    WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_USER_DATA_PATH: profile, WORLDLINEBOX_E2E_LOCALE: 'zh-CN',
    WORLDLINEBOX_E2E_PERF_OFFSCREEN: '1', WORLDLINEBOX_E2E_DSH_SILENT: '1',
  }) });
  try {
    expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(profile);
    const page = await app.firstWindow(), native = await app.browserWindow(page);
    await native.evaluate(win => {
      if (!win.webContents.isOffscreen()) throw Error('Expected an offscreen test window');
      win.on('show', () => win.hide()); win.hide(); win.setMinimumSize(0, 0); win.setSize(1440, 960);
      win.webContents.setAudioMuted(true); win.webContents.setBackgroundThrottling(false);
    });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.locator('[data-application-module="companions"]').click();
    await expect(page.locator('.bot-chat-header h2')).toHaveText('大肥鱼');
    await page.getByRole('button', { name: '稍后设置', exact: true }).click();
    seedHistory(profile);
    await page.getByRole('button', { name: '记忆', exact: true }).click();
    const workspace = page.getByRole('dialog', { name: '记忆工作台', exact: true });
    const timeline = workspace.locator('.bot-observations');
    const rows = timeline.locator('.bot-observation-item');
    const source = timeline.getByRole('combobox', { name: '按来源筛选' });
    const button = (name: string) => timeline.getByRole('button', { name, exact: true });
    const capture = async (name: string) => {
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
      });
      await page.screenshot();
      const png = await native.evaluate(async win =>
        (await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'));
      const file = test.info().outputPath(name);
      await writeFile(file, Buffer.from(png, 'base64'));
      await test.info().attach(name, { path: file, contentType: 'image/png' });
    };
    const verify = async (expected: typeof editions) => {
      await expect(rows).toHaveCount(expected.length);
      // Adjacent pages and source filters have matching counts. Wait for
      // content so a still-visible previous page cannot satisfy the check.
      await expect.poll(() => rows.evaluateAll(nodes => nodes.map(node => ({
        source: node.getAttribute('data-source'), text: node.querySelector('p')?.textContent,
        at: Date.parse(node.querySelector('time')!.dateTime),
      })))).toEqual(expected.map(item => ({
        ...item, text: item.text === article ? article.slice(0, 240).trimEnd() + '…' : item.text,
      })));
      await expect(timeline).not.toContainText('内部提醒指令');
    };
    const checkLayout = async () => {
      const overflow = await workspace.evaluate(element => Array.from(element.querySelectorAll(
        '.bot-observations, .obs-layout, .obs-heading, .bot-observation-list, .obs-record-body, .obs-record-body p, .obs-layout > footer, .exp-plan, .exp-plan dl, .exp-plan dd'
      )).filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className || el.tagName));
      expect(overflow).toEqual([]);
      await expect(source).toBeInViewport();
      await expect(button('更多')).toBeInViewport();
      await expect(button('下一页')).toBeInViewport();
    };
    const tab = workspace.getByRole('button', { name: '日常经历', exact: true });
    const openMs = await measure(page, tab, 'timeline-open', editions[0]!.text);
    await verify(editions.slice(0, 24));
    await expect(timeline.locator('.obs-nav,[role="tablist"]')).toHaveCount(0);
    await expect(timeline.getByRole('button', { name: /^(观察明细|手记与回顾|录像音轨转写)$/u })).toHaveCount(0);
    await expect(timeline.locator('.obs-recent-days')).toContainText('36 条消息 · 12 次日程');
    await expect(source.locator('option')).toHaveText([
      '全部来源', '私聊 · 12', '伙伴私聊 · 12', '群聊 · 12', '日程 · 12', '画面 · 0', '录像 · 0', '音轨转写 · 0', '日记与回顾 · 0',
    ]);
    await capture('experiences-1440.png');
    await checkLayout();
    await button('更多').click();
    await expect(button('手记与回顾')).toBeInViewport();
    await expect(button('录像音轨转写')).toBeInViewport();
    await capture('experiences-tools.png');
    await page.keyboard.press('Escape');
    await expect(button('手记与回顾')).toHaveCount(0);
    const nextMs = await measure(page, button('下一页'), 'timeline-next', editions[24]!.text);
    await verify(editions.slice(24));
    await expect(button('下一页')).toBeDisabled();
    await button('上一页').click();
    await verify(editions.slice(0, 24));
    await button('最新在前').click();
    await verify(editions.toReversed().slice(0, 24));
    await button('下一页').click();
    await verify(editions.toReversed().slice(24));
    await button('最早在前').click();
    await verify(editions.slice(0, 24));
    for (const kind of sources) {
      await source.selectOption(kind);
      await verify(editions.filter(row => row.source === kind));
      await expect(button('下一页')).toBeDisabled();
      if (kind === 'schedule') {
        await expect(rows.locator('[data-outcome=done]')).toHaveCount(12);
        await expect(rows.first()).toContainText('核对街区简讯');
        await capture('experiences-schedule.png');
      }
    }
    await button('清除筛选').click();
    await verify(editions.slice(0, 24));
    await native.evaluate(win => win.setSize(620, 900));
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(620);
    await capture('experiences-620.png');
    await checkLayout();
    await source.selectOption('direct');
    await verify(editions.filter(row => row.source === 'direct'));
    const story = rows.filter({ hasText: article.slice(0, 24) });
    await story.getByRole('button', { name: '展开消息' }).click();
    await expect(story.locator('p')).toHaveText(article);
    await story.evaluate(row => row.scrollIntoView({ block: 'start' }));
    await capture('experiences-expanded.png');
    await checkLayout();
    await story.getByRole('button', { name: '收起', exact: true }).click();
    await expect(story.locator('p')).not.toContainText(article.slice(-18));
    await button('前一天').click();
    await expect(rows).toHaveCount(24);
    await expect(rows.first()).toContainText('街区简讯第 ' + archiveCount + ' 条');
    await button('下一页').click();
    await expect(rows.first()).toContainText('街区简讯第 ' + (archiveCount - 24) + ' 条');
    await button('下一页').click();
    await expect(rows.first()).toContainText('街区简讯第 ' + (archiveCount - 48) + ' 条');
    await expect(rows.last()).toContainText('街区简讯第 ' + (archiveCount - 71) + ' 条');
    await expect(button('下一页')).toBeDisabled();
    // Reuse this isolated archive as one very busy day. All timestamps
    // coincide so publication sequence must carry the whole order.
    const dense = new Date(anchor);
    dense.setDate(dense.getDate() - 2);
    const db = new DatabaseSync(path.join(profile, 'companion-bot-v2', 'bot.sqlite'));
    try {
      db.exec('PRAGMA busy_timeout=5000');
      const update = db.prepare("UPDATE bot_history_projection SET timestamp=? WHERE message_id GLOB 'archive-*'");
      expect(update.run(dense.getTime()).changes).toBe(archiveCount);
    } finally { db.close(); }
    const denseOpenMs = await measure(page, button('前一天'), 'dense-open', '街区简讯第 ' + archiveCount + ' 条');
    const denseNextMs = await measure(page, button('下一页'), 'dense-next', '街区简讯第 ' + (archiveCount - 24) + ' 条');
    await expect(rows).toHaveCount(24);
    await expect(rows.last()).toContainText('街区简讯第 ' + (archiveCount - 47) + ' 条');
    const timings = { rows: archiveCount + editions.length, days: historyDays + 1, pageSize: 24, openMs, nextMs,
      sameMillisecond: { rows: archiveCount, denseOpenMs, denseNextMs },
      environment: 'Isolated offscreen Electron, synthetic publications, click to two animation frames after render' };
    console.info('Daily experiences', timings);
    await writeFile(test.info().outputPath('experiences-timing.json'), JSON.stringify(timings, null, 2));
    const diary=await seedPeerDiary(profile);
    await native.evaluate(win=>win.setSize(1440,960));
    await workspace.getByRole('button',{name:'日记',exact:true}).click();
    const peer=workspace.locator('[data-memory-conversation="evening-editors"]');
    await expect(peer).toHaveCount(1);
    await expect(peer).toContainText('大肥鱼和知夏');
    await peer.locator('.bot-memory-row-open').click();
    await expect(workspace.locator('.bot-memory-reading-heading')).toContainText('只读');
    await expect(workspace).toContainText(diary);
    await expect(workspace.getByText('伙伴请求格式不正确。')).toHaveCount(0);
    await capture('journal-peer.png');
    await tab.click();
    await expect(timeline.locator('.exp-plan')).toContainText('待处理 1 批');
    const nearby = /^(今天|明天) \d{2}:\d{2} 起$/u;
    const fullDate = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/u;
    await expect(timeline.locator('.exp-plan dd')).toHaveText([nearby, nearby, fullDate]);
    await expect(timeline.locator('.exp-plan dd time').first()).toHaveAttribute('title', fullDate);
    await expect(timeline.locator('.exp-settling')).toContainText('满 30 天');
    await button('查看手记').click();
    await expect(rows.first()).toContainText(diary);
    await capture('peer-entry.png');
    for (const width of [940, 620]) {
      await native.evaluate((win,w)=>win.setSize(w,900), width);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
      await checkLayout();
      await expect(timeline.locator('.exp-plan dd').last()).toBeInViewport();
      await capture(`peer-entry-${width}.png`);
      if (width===940) {
        const summary=timeline.locator('.exp-plan summary');
        await summary.click();
        await expect(timeline.locator('.exp-plan details')).toContainText('一日回顾');
        await checkLayout();
        await capture('peer-entry-explained.png');
        await summary.click();
      }
    }
    await native.evaluate(win=>win.setSize(1440,960));
    await workspace.getByRole('button',{name:'关闭记忆工作台',exact:true}).click();
    seedReview(profile);
    seedReview(profile,true);
    await page.reload();
    await page.locator('[data-application-module="companions"]').click();
    await page.getByRole('button', { name: '稍后设置', exact: true }).click();
    const bell=page.getByRole('button',{name:'通知',exact:true});
    const notifications=page.getByRole('dialog',{name:'通知',exact:true});
    const reminder=notifications.locator('.bot-notification-list button');
    await expect(page.locator('.bot-chat-context')).not.toContainText('梦境建议');
    await expect(page.locator('.bot-chat-context')).not.toContainText('知夏');
    await expect(bell.locator('.bot-pending-count')).toHaveText('2');
    await bell.click();
    const triggerBox=await bell.boundingBox(), popupBox=await notifications.boundingBox();
    expect(popupBox!.width).toBeLessThan(360);
    expect(popupBox!.y-triggerBox!.y-triggerBox!.height).toBeCloseTo(8,0);
    expect(popupBox!.x).toBeLessThan(triggerBox!.x);
    expect(popupBox!.x+popupBox!.width).toBeGreaterThan(triggerBox!.x);
    await expect(reminder).toHaveCount(2);
    await expect(reminder.first()).toContainText('大肥鱼');
    await expect(reminder.last()).toContainText('知夏 · 小城晚报编辑部');
    await capture('peer-entry-reminder.png');
    await native.evaluate(win=>win.setSize(620,600));
    await expect.poll(()=>page.evaluate(()=>innerWidth)).toBe(620);
    await expect(reminder.last()).toBeInViewport({ratio:1});
    await capture('peer-entry-notifications-small.png');
    await native.evaluate(win=>win.setSize(1440,960));
    await expect.poll(()=>page.evaluate(()=>innerWidth)).toBe(1440);
    await page.keyboard.press('Escape');
    await expect(notifications).toHaveCount(0);
    await expect(bell).toBeFocused();
    await page.locator('.bot-conversation').first().click({button:'right'});
    await expect(page.getByRole('menuitem',{name:'查找聊天记录'})).toBeVisible();
    await capture('peer-entry-chat-menu.png');
    await page.keyboard.press('Escape');
    await page.locator('.bot-message-text').last().click({button:'right'});
    await expect(page.getByRole('menuitem',{name:'复制消息'})).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByRole('tab',{name:/通讯录/}).click();
    const contact=page.locator('.bot-contact-row .bot-contact').filter({hasText:'大肥鱼'}).first();
    await contact.click({button:'right'});
    await expect(page.getByRole('menuitem',{name:'伙伴日程'})).toBeVisible();
    await capture('peer-entry-contact-menu.png');
    await page.getByRole('menuitem',{name:'查看通知'}).click();
    await expect(notifications.getByRole('button',{name:'全部通知'})).toBeVisible();
    await expect(reminder).toHaveCount(1);
    await expect(reminder).toContainText('大肥鱼');
    await reminder.click();
    await expect(notifications).toHaveCount(0);
    const reject=workspace.getByRole('button',{name:'驳回此项',exact:true});
    await expect(reject).toBeVisible();
    await expect(workspace).toContainText('检查这条钟声记录是否重复');
    await reject.click();
    await expect(reject).toHaveCount(0);
    await workspace.getByRole('button',{name:'关闭记忆工作台',exact:true}).click();
    await expect(bell.locator('.bot-pending-count')).toHaveText('1');
    await bell.click();
    await expect(reminder).toContainText('知夏');
    await contact.click({button:'right'});
    await expect(notifications).toHaveCount(0);
    await page.getByRole('menuitem',{name:'日常经历',exact:true}).click();
    await expect(timeline).toBeVisible();
    await workspace.getByRole('button',{name:'关闭记忆工作台',exact:true}).click();
    await expect(contact).toBeVisible();
    await page.locator('.bot-contact-row .bot-contact').filter({hasText:'知夏'}).first().click({button:'right'});
    await page.getByRole('menuitem',{name:'记忆工作台',exact:true}).click();
    await expect(workspace.locator('header').first()).toContainText('知夏');
    await workspace.getByRole('button',{name:'关闭记忆工作台',exact:true}).click();
    await expect(page.locator('.bot-chat-header h2')).toHaveText('大肥鱼');
    await expect(contact).toBeVisible();
    await page.getByRole('button',{name:'查看知夏的通知',exact:true}).click();
    await reminder.click();
    await expect(workspace).toContainText('复核编辑部的钟楼选题');
    await expect(page.locator('.bot-chat-header h2')).toHaveText('小城晚报编辑部');
    await reject.click();
    await expect(reject).toHaveCount(0);
    await workspace.getByRole('button',{name:'关闭记忆工作台',exact:true}).click();
    await expect(bell.locator('.bot-pending-count')).toHaveCount(0);
    await bell.click();
    await expect(notifications).toContainText('暂无需要处理的通知');
    await native.dispose();
  } finally {
    await app.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
