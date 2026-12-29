#!/usr/bin/env node
'use strict';

// This never opens a user's profile. The verifier owns the temp home, bundled
// CPU model, loopback gateway and its worker for the full lifetime of this run.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { lstatSync } = require('node:fs');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { withIndexedMemory } = require('./verify-bot-memory-recall.cjs');
const companionId = 'stress-companion';
process.env.WORLDLINEBOX_VCP_COMPANION_ID = companionId;
const size = Number(process.argv[2] ?? 5000);
assert(Number.isSafeInteger(size) && size >= 64 && size <= 50000, 'Expected 64 to 50000 entries');
const topics = [
  ['石桥关卡', '游戏开发,关卡,石桥,碰撞,跳跃,原型', '碰撞盒,镜头跟随,落地动画,桥面摩擦'],
  ['深海遗迹', '游戏开发,关卡,遗迹,气泡,音效,水下', '气泡特效,水下音效,潜水速度,入口照明'],
  ['港口市集', '游戏开发,港口,关卡,角色,寻路,摊位', '货船路线,摊主对白,角色寻路,金币价格'],
  ['雪山小屋', '游戏开发,雪山,场景,雪地,音效,关卡', '积雪贴图,风声采样,脚步音效,角色体力'],
  ['烹饪实验', '晚饭,烹饪,食谱,蔬菜,厨房', '芝士焗饭,煎豆腐,土豆汤,凉拌藕片'],
  ['观赛记录', '游戏视频,对局,复盘,战术,赛事', '边路换线,比赛解说,战术复盘,阵容分析'],
  ['旅行视频', '视频,旅行,游记,风光,街景', '海岛游记,古镇街景,徒步纪录片,车站风光'],
  ['日常通勤', '骑行,通勤,骑车,运动,里程', '骑车路线,累计里程,车胎气压,刹车检查'],
  ['音乐练习', '练习,音乐,钢琴,节奏,课程', '左手节奏,视奏练习,指法,音阶'],
  ['阳台绿植', '绿植,阳台,园艺,土壤,浇水', '常春藤浇水,薄荷分盆,茉莉修剪,土壤湿度'],
  ['工作例会', '工作,软件,构建,工程,测试', '数据库备份,软件版本,集成测试,构建时间'],
  ['配音整理', '游戏开发,配音,角色,台词,音效', '角色台词,对白录制,旁白音量,口型同步'],
].map(([title, tags, words]) => ({title, tags, words:words.split(',')}));
const anchors = [
  ['2026-04-04', '甲组《灯塔》桌游原定青鹭湾南门集合，下周六做纸面原型试玩。', '甲组,灯塔,桌游,南门,青鹭湾,集合,试玩'],
  ['2026-04-05', '乙组《灯塔》摄影原定青鹭湾西门集合，准备拍摄风景。', '乙组,灯塔,摄影,西门,集合,青鹭湾'],
  ['2026-04-06', '更正甲组《灯塔》桌游试玩的集合地点，从南门改到白塔书店。', '甲组,灯塔,桌游,试玩,白塔书店,集合,南门'],
  ['2026-04-08', '白塔书店装修，林队确认那场纸面原型试玩最后移到云雀咖啡馆，之前两个地址都作废。', '白塔书店,装修,原型,试玩,林队,云雀咖啡馆'],
  ['2026-04-09', '水獭模型项目的测试代号改成琥珀萤火虫。', '水獭,测试,模型,琥珀萤火虫,项目'],
  ['2026-04-10', '今天复述了水獭模型的新代号琥珀萤火虫。', '水獭,测试,模型,琥珀萤火虫,项目'],
];
function entry(i) {
  const e = { sourceEventId:'event-' + i, sourceMessageIds:['message-' + i], hostAuthor:'小溪' };
  if (i < anchors.length) [e.diaryDate, e.content, e.tags] = anchors[i];
  else {
    const { title, tags, words } = topics[i % topics.length], round = Math.floor(i / topics.length);
    const hour = (i * 5) % 16 + 7, minute = i * 31 % 60;
    e.diaryDate = new Date(Date.UTC(2026, 11, 28 - Math.floor((size-i)/6))).toISOString().slice(0,10);
    e.tags = tags;
    const plan = ['初次尝试', '回顾上次的问题', '对比前后效果', '确定调整方案', '完成最后一次检查'][round % 5];
    e.content = '[' + hour + '时' + minute + '分] ' + title + ' · 第' + (round + 1) + '次记录。' +
      '今天和伙伴一起看了' + words[round % 4] + '，' + plan + '。' +
      ['下周打算继续看', '下一步和朋友讨论', '原计划取消，改为检查'][round % 3] + words[(round + 1) % 4] + '。';
    if (i % 30 === 0) e.content += words.map((word, j) => '第' + (j+1) + '项记下了' + word +
      '的细节，和上周不同，这次先保留旧版，等周末试完再决定是否替换。').join('');
  }
  return e;
}

const samples = {}, report = { size, model:'embeddinggemma-2', dimension:768, cpuThreads:4 };
const startTime = performance.now();
const elapsed = () => Math.round(performance.now() - startTime);
function summary(values) {
  const sorted = [...values].sort((a,b) => a-b);
  const at = q => +sorted[Math.ceil(sorted.length * q) - 1].toFixed(2);
  return { n:values.length, p50:at(.5), p95:at(.95), p99:at(.99), max:at(1) };
}
function print(stage, facts) { console.log(JSON.stringify({ stage, elapsedMs:elapsed(), ...facts })); }
async function run({ home, start, queryModelCalls }) {
  let session = start();
  const ids = [], seen = new Set();
  const call = (op, payload = {}) => session.request(op, payload, {timeoutMs:240000});
  async function timed(label, op, payload) {
    const then = performance.now();
    const result = await call(op, payload);
    (samples[label] ??= []).push(performance.now() - then);
    return result;
  }
  function peak() {
    if (process.platform !== 'win32' || !Number.isSafeInteger(session.pid)) return;
    const bytes = Number(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '(Get-Process -Id ' + session.pid + ').PeakWorkingSet64'], { windowsHide:true, encoding:'utf8' }));
    report.peakWorkerMiB = Math.max(report.peakWorkerMiB || 0, Math.ceil(bytes / 1048576));
  }
  const strict = query => ({ query, diaries:['Companion'], k:8, engine:'rivermemo', fallback:'none', turnReferences:true });
  const ask = i => {
    const {title, words} = topics[i % topics.length];
    return '之前' + title + '的' + words[Math.floor(i / topics.length) % 4] + '有什么变化？';
  };
  function checkHits(result, ingesting = false) {
    if (!result.meta.nativeJointQueryUsed) {
      assert.ok(ingesting && result.meta.engine === 'knn' && result.meta.degraded && result.meta.fallbackReason);
      report.fallbackDuringWrites = (report.fallbackDuringWrites ?? 0) + 1;
    }
    assert.ok(result.results.length);
    for (const h of result.results) {
      assert.ok(Number.isFinite(h.score));
      if (h.noteId && h.checksum) { assert.ok(seen.has(h.noteId)); continue; }
      // The raw upstream pool may include a just-created file that does not
      // have a host indexing receipt yet. Only those 16 files qualify. Never
      // accept an unproven citation. Recheck the same prompts after bot.sync.
      assert.ok(ingesting && !h.noteId && ids.slice(size).some(id => h.sourceFile?.includes(id)),
        'Missing reference on a settled result: ' + JSON.stringify(h).slice(0,350));
      report.awaitingReceipt = (report.awaitingReceipt ?? 0) + 1;
    }
  }
  async function sync(expected) {
    await timed('sync', 'sync');
    for (let j = 0; j <= expected; j += 8) {
      const status = await call('bot.sync', {timeoutMs:120000});
      if (!status.pending) {
        assert.equal(status.indexed, expected);
        assert.equal(status.uncertain, 0);
        return;
      }
      assert.ok(status.receipts.length);
    }
    assert.fail('Unsettled writes');
  }
  try {
    for (let i = 0; i < size; i++) {
      const payload = entry(i);
      if (i === 5) payload.derivedNoteIds = [ids[4]];
      const row = await timed('remember', 'bot.remember', payload);
      assert.equal(row.state,'pending');
      assert.ok(!seen.has(row.id));
      ids.push(row.id); seen.add(row.id);
      if ((i + 1) % 256 === 0 || i === size - 1) {
        await sync(i + 1);
        print('indexed', { count:i+1 });
      }
    }
    report.indexedMs = elapsed();
    const job = await call('invoke', {target:'knowledge', method:'requestActiveFullTraining', args:[{}]});
    for (;;) {
      const state = await call('invoke', {target:'training', method:'getTrainingStatus', args:[]});
      if (state.taskId === job.taskId && state.finishedAt) { assert.equal(state.status, 'completed', JSON.stringify(state)); break; }
      assert.ok(elapsed() - report.indexedMs < 240000, 'Full training timed out');
      await delay(400);
    }
    report.trainMs = elapsed() - report.indexedMs;
    peak();
    await session.close();
    const cold = elapsed();
    session = start();
    checkHits(await call('retrieve',strict(ask(0))));
    report.restartMs = elapsed() - cold;
    print('trained', report);
    const all = new Set();
    let cursor;
    do {
      const page = await timed('catalog','bot.catalog',{limit:24, cursor});
      assert.equal(page.total,size);
      for (const row of page.items) {
        assert.ok(seen.has(row.id) && !all.has(row.id) && row.indexState === 'indexed');
        all.add(row.id);
      }
      cursor = page.nextCursor;
    } while (cursor);
    assert.equal(all.size,size);
    report.catalogItems = all.size;
    let relevant = 0;
    for (let i = 0; i < 48; i++) {
      const result = await timed('firstPass','retrieve',strict(ask(i)));
      checkHits(result);
      if (result.results.some(h => h.text.includes(topics[i % topics.length].title))) relevant++;
    }
    report.topicHitAt8 = relevant + '/48';
    for (let i = 0; i < 48; i++) checkHits(await timed('repeat','retrieve',strict(ask(i))));
    // Check passive diary injection separately from direct joint reads. This
    // exercises the native RAG placeholder without a chat endpoint.
    for (let i = 0; i < topics.length; i++) {
      const result = await timed('passive','preprocess',{messages:[
        { role:'system', content:'[[Companion日记本::Group::Time::RiverMemo]]' },
        { role:'user', content:ask(i) },
      ],options:{folding:false,sync:false}});
      const injected = result.messages.filter(m => m.role === 'system').map(m => m.content).join('');
      assert.doesNotMatch(injected,/\[\[Companion日记本|RAG处理失败/u);
      assert.ok(injected.includes('次记录'), 'Missing passive recall on ' + ask(i));
    }
    const query = '帮我追溯甲组《灯塔》桌游试玩的集合地点怎么改的？';
    for (const [prompt, range, expected] of [[query,{},[0,2,3]],
      [query,{fromDate:'2026-04-06',toDate:'2026-04-08'},[2,3]], [query.replace('甲组','丙组'),{},[]]]) {
      const trace = await timed('thread','bot.thread',{query:prompt,...range});
      const actual = trace.results.map(h=>h.sourceEventId);
      print('trace',{actual,expected});
      assert.deepEqual(actual,expected.map(i=>'event-'+i));
    }
    // One shared production worker receives 8 outstanding requests at a time.
    // Include real writes competing with retrieval alongside idempotent replays.
    const burst = elapsed(), additions = 16;
    for (let round = 0; round < 48; round++) {
      await Promise.all(Array.from({length:8}, async (_, slot) => {
        const i = (round * 7 + slot) % 48;
        if (slot <= 3) return checkHits(await timed('burstRetrieve','retrieve',{...strict(ask(i)), fallback:'knn'}),true);
        if (slot === 4) {
          const result = await timed('burstLightMemo','search',{query:ask(i),options:{folder:'Companion',sync:false,k:8}});
          assert.ok(!result.plugin_error && result.status !== 'error', JSON.stringify(result).slice(0,400));
          if (!JSON.stringify(result).includes('记录')) {
            if (!report.noText) print('lightMemoWithoutFixtureText', { i, result:JSON.stringify(result).slice(0,400) });
            report.noText = (report.noText ?? 0) + 1;
          }
        } else if (slot === 5) {
          const target = (i * 79) % size;
          const note = await timed('burstRead','bot.note.read',{id:ids[target]});
          assert.equal(note.content,entry(target).content);
        } else if (slot === 6) {
          const key = topics[i % topics.length].title;
          const page = await timed('burstFilter','bot.catalog',{limit:24,query:key});
          assert.ok(page.items.length && page.items.every(row=>row.content.includes(key)));
        } else {
          const target = size + round % additions;
          const row = await timed('burstWrite','bot.remember',entry(target));
          if (round < additions) { assert.ok(!seen.has(row.id)); ids.push(row.id); seen.add(row.id); }
          else assert.equal(row.id,ids[target]);
        }
      }));
    }
    report.burstMs = elapsed() - burst;
    await sync(size+additions);
    for (let i=0;i<48;i++) checkHits(await timed('settled','retrieve',strict(ask(i))));
    assert.equal(report.noText ?? 0,0,'LightMemo returned no fixture entry');
    peak();
    const marker = '琥珀萤火虫';
    const windows = () => call('bot.diary.windows',{keywords:[marker],limit:10});
    assert.equal((await windows()).items.length,2);
    const source = {id:ids[4],companionId};
    const preview = await call('bot.forget.preview', source);
    assert.equal(preview.count,2);
    await timed('forget','bot.forget',{...source, approval:{...preview,expires:Date.now()+120000}});
    assert.equal((await windows()).items.length,0);
    // Stop only the child we created, after successful write acknowledgments.
    // A new process must recover both the additions and the withdrawal.
    const worker = session, crash = elapsed();
    assert.ok(Number.isSafeInteger(worker.pid) && worker.pid > 0 && worker.pid !== process.pid);
    const killed = call('retrieve',strict(ask(7))).catch(() => {});
    process.kill(worker.pid,'SIGKILL');
    await Promise.allSettled([worker.closed,killed]);
    // Respect the same proper-lockfile lease as BotMemoryService. Only the
    // native workspace implementation may reclaim a stale lock.
    for (;;) {
      const lock = lstatSync(join(home,'.runtime-lock'),{throwIfNoEntry:false});
      if (!lock || Date.now()-lock.mtimeMs > 10050) break;
      assert.ok(elapsed()-crash < 12000, 'Workspace lease was renewed after the crash');
      await delay(100);
    }
    session = start();
    const status = await call('bot.status');
    report.crashToReadMs = elapsed()-crash;
    assert.equal(status.indexed, size+additions-2);
    assert.equal(status.uncertain+status.pending,0);
    assert.equal((await windows()).items.length,0);
    assert.equal((await call('bot.remember',entry(4))).withdrawn,true);
    for (let i = size; i < size+additions; i++)
      assert.equal((await call('bot.note.read',{id:ids[i]})).content,entry(i).content);
    const results = await call('retrieve',{...strict(marker),fallback:'knn'});
    assert.ok(results.results.length && !JSON.stringify(results.results).includes(marker));
    report.afterRestart = status;
    report.afterRestartEngine = results.meta.engine;
    peak();
    report.queryModelCalls = queryModelCalls();
    report.ok = true;
  } finally {
    report.milliseconds = Object.fromEntries(Object.entries(samples).map(([key,values])=>[key,summary(values)]));
    print('summary',report);
    await session.close();
  }
}
withIndexedMemory([],run,{managed:true,automaticTraining:true,batchWindowMs:1000}).catch(error=>{ console.error(error); process.exitCode=1; });
