// Opt in from the repository root after staging the native VCP dependencies.
// $env:WLB_HISTORY_STRESS='100000'
// Optional: $env:WLB_HISTORY_SYNC_EVERY='20000' for periodic indexing instead of one cold backlog.
// node scripts/run-vitest-with-electron.mjs run --config vitest.config.ts tests/unit/bot-memory-history-stress.test.ts --maxWorkers=1 --reporter=verbose
// Remove-Item Env:WLB_HISTORY_STRESS,Env:WLB_HISTORY_SYNC_EVERY -ErrorAction SilentlyContinue
import { it } from 'vitest';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, cp, mkdir, mkdtemp, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BotMemoryService, type BotMemoryScope } from '../../src/main/companion-bot/memory-service';
import { removeOwnedDirectorySync } from '../helpers/remove-owned-test-directory';

const count = Number(process.env.WLB_HISTORY_STRESS);
const syncEvery = Number(process.env.WLB_HISTORY_SYNC_EVERY ?? count);
const primary = { companionId: 'stress', conversationId: 'direct', securityDomainId: 'direct' };
const other = { ...primary, conversationId: 'club', securityDomainId: 'club' };
const page = 100, batch = 1000, live = 64;
const subjects = [
  ['海边散步', '防晒霜', '红树林栈道'], ['城市骑行', '头盔', '运河边的小公园'], ['图书交换', '旧书', '青石路书店'],
  ['周末露营', '防潮垫', '青松营地'], ['月食观测', '望远镜', '山顶观景台'], ['水彩写生', '画笔', '白桦林'],
  ['羽毛球赛', '球拍', '体育馆东门'], ['手工陶艺', '围裙', '河岸工作室'], ['秋日摄影', '相机', '湿地公园'],
] as const;
const notes = [
  '出发前留十分钟检查随身物品。回程如果天色太晚，最好在有路灯的地方一起等车。',
  '入口旁的长椅可以休息，饮水机在大厅的左手边。天气好就把午餐带到外面去吃。',
  '下午的活动两点才开始，上午不用赶。靠窗那排座位风大，最好再带一件薄外套。',
  '附近有家新开的面包店，我上次试过他们家的核桃面包。周一休息，别跑空了。',
  '上次回程的时候临时下雨，打不到车。这次我提前查好末班公交，大家就不用担心了。',
  '还有两位朋友第一次来，我会在路口等着。路口那块蓝色的指示牌特别显眼。',
  '先拍一张集合照吧。分组之后大家可以按自己的节奏走，结束时再到入口碰面。',
  '这边手机偶尔没信号，出门的时候先把路线截个图存下来。真找不到就回原地等。',
];
const topic = (i: number) => 'day-' + String(Math.floor(i / page)).padStart(5, '0');
const marker = (i: number, scope = primary) => (scope === primary ? 'SEA' : 'LAKE') + String(i).padStart(7, '0');
function message(i: number, scope = primary) {
  const day = Math.floor(i / page), hour = 8 + Math.floor(i % page / 10);
  const [title, item, place] = subjects[day % subjects.length]!;
  const route = (day * 13 + hour) % 80 + 1;
  const texts = [
    `明天的${title}还照原计划吗？几点从家里出发比较好？`,
    `在${place}见吧。坐${route}路车到终点，再往东走${route % 12 + 2}分钟就到了。`,
    `我带了${item}，再装${route % 3 + 1}瓶水，可以吗？`,
    '好呀，路上慢点。😊',
    '现在外面还在下雨，如果一直不停，我们就找个室内的地方聊一会儿吧。\n我把地图发到群里，等大家都到了再决定。',
    `没问题，我来联系其他人，${hour}点以后再确认一次。`,
    ['收到！', '行，晚点见。', '嗯嗯。', '好～', '谢谢你！'][route % 5],
    `这次要用的${item}我放在门口了，记得帮我带上。`,
    i % 10 === 8 ? `顺便记录一下上次${title}的安排，以后就不用翻好几页聊天记录了。\n` +
      Array.from({ length: 2 + route % 7 }, (_, n) => notes[(day + n + hour) % notes.length]).join('\n') : '',
    `嗯，到了${place}之后告诉我，我过去找你。`,
  ];
  return { id: 'msg-' + i, role: i % 2 ? 'assistant' as const : 'user' as const, topicId: topic(i),
    topicTitle: title + ' 第' + (day + 1) + '天', timestamp: Date.UTC(2023, 0, day + 1, 0, i % page * 6),
    content: texts[i % texts.length] + ' ' + marker(i, scope) };
}

// Verify persisted CDS text independently, using read-only handles after worker shutdown.
function verifyDisk(root: string, scope: BotMemoryScope, total: number, removed = -1) {
  const home = path.join(root, createHash('sha256').update(JSON.stringify([scope.companionId, scope.securityDomainId])).digest('hex'));
  const ledger = new DatabaseSync(path.join(home, 'bot-adapter.sqlite'), { readOnly: true });
  try {
    assert.equal(ledger.prepare("SELECT count(*) n FROM history_receipts WHERE state='done'").get()!.n, total);
    assert.equal(ledger.prepare("SELECT count(*) n FROM tombstones WHERE kind='message'").get()!.n, Number(removed >= 0));
  } finally { ledger.close(); }
  const db = new DatabaseSync(path.join(home, 'chat/AppData/databases/chat_data.sqlite3'), { readOnly: true });
  let seen = 0;
  try {
    assert.equal(db.prepare('PRAGMA quick_check').get()!.quick_check, 'ok');
    for (const row of db.prepare('SELECT msg_id,topic_id,role,timestamp,content_raw FROM messages WHERE deleted_at IS NULL ORDER BY timestamp').iterate()) {
      const expected = message(seen >= removed && removed >= 0 ? seen + 1 : seen, scope);
      assert.equal(row.msg_id, expected.id);
      assert.equal(row.topic_id, 'id-' + expected.topicId);
      assert.equal(row.role, expected.role);
      assert.equal(row.timestamp, expected.timestamp);
      assert.equal(row.content_raw, expected.content);
      seen++;
    }
  } finally { db.close(); }
  assert.equal(seen, total - Number(removed >= 0));
  return seen;
}

it.skipIf(!process.env.WLB_HISTORY_STRESS)('persists and searches managed Chinese chat histories under load', async () => {
  for (const size of [count, syncEvery]) {
    assert(Number.isInteger(size) && size >= batch && size <= 100000 && size % batch === 0, 'Set sizes to multiples of 1000 up to 100000');
  }
  const nodePath = process.env.WORLDLINEBOX_BOT_NODE || path.resolve('resources/portable-tools/win32-x64/node/node.exe');
  const staged = path.resolve('.tools/bot-memory-release/vcp-memory');
  const temp = await mkdtemp(path.join(tmpdir(), 'wlb-history-load-'));
  const packageRoot = path.join(temp, 'package'), root = path.join(temp, 'homes');
  const samples = new Map<string, number[]>();
  const started = performance.now();
  const seconds = () => +((performance.now() - started) / 1000).toFixed(2);
  const report = (stage: string, result: object) => process.stdout.write('history ' + stage + ' ' + JSON.stringify(result) + '\n');
  async function timed<T>(label: string, call: () => Promise<T>) {
    const start = performance.now();
    const result = await call();
    const values = samples.get(label) ?? [];
    values.push(performance.now() - start);
    samples.set(label, values);
    return result;
  }
  // Only exact withdrawal needs a vector runtime. There is no diary to embed.
  const start = () => new BotMemoryService({ root, runtime: async () => ({ nodePath, packageRoot }), maxActiveDomains: 2,
    embedding: async () => ({ model: 'offline', modelSignature: 'offline64-v1', dimension: 64, apiKey: 'offline',
      baseUrl: 'http://127.0.0.1:9/document', queryBaseUrl: 'http://127.0.0.1:9/query' }) });
  let service = start();
  let inputBytes = 0, minChars = Infinity, maxChars = 0;
  async function append(label: string, scope: BotMemoryScope, first: number, length: number, replay = false) {
    const messages = Array.from({ length }, (_, j) => message(first + j, scope));
    if (!replay) {
      for (const { content } of messages) {
        inputBytes += Buffer.byteLength(content);
        minChars = Math.min(minChars, content.length);
        maxChars = Math.max(maxChars, content.length);
      }
    }
    const result = await timed(label, () => service.appendHistory(scope, messages)) as { appended: { messageId: string; episode: string }[] };
    assert.equal(result.appended.length, replay ? 0 : length);
    result.appended.forEach((row, j) => {
      assert.equal(row.messageId, messages[j]!.id);
      assert.equal(row.episode, messages[j]!.topicId);
    });
  }
  async function read(label: string, scope: BotMemoryScope, i: number, deep: boolean, raw = false) {
    const method = deep ? 'DeepMemo' : 'TopicMemo';
    const seq = i % page + 1;
    const args = deep ? { keyword: marker(i, scope), limit: 1, windowSize: 1 } : { topic_id: topic(i), startSeq: seq, endSeq: seq };
    const key = label + '.' + method;
    if (raw) {
      const text = JSON.stringify(await timed(key, () => service.tool(scope, method, args)));
      assert(text.includes(marker(i, scope)), key + ' missing ' + marker(i, scope));
      assert(!text.includes(scope === primary ? 'LAKE' : 'SEA'));
      return;
    }
    const result = await timed(key, () => service.readScoped(scope, method, args)) as {
      available: boolean; records: { seq: number; topicId: string; content: string; sourceMessageIds: string[] }[];
      provenance: { sourceMessageIds: string[] };
    };
    assert(result.available && result.provenance.sourceMessageIds.includes(message(i).id), key + ' missing ' + marker(i, scope));
    assert(result.records.some(r => r.seq === seq && r.content === message(i, scope).content));
    for (const row of result.records) {
      const expected = message(i - seq + row.seq, scope);
      assert.equal(row.topicId, topic(i));
      assert.deepEqual(row.sourceMessageIds, [expected.id]);
      assert.equal(row.content, expected.content);
    }
  }
  async function absent(scope: BotMemoryScope, keyword: string) {
    const result = await timed('absent.DeepMemo', () => service.readScoped(scope, 'DeepMemo', { keyword })) as { available: boolean; records: unknown[] };
    assert(result.available);
    assert.deepEqual(result.records, []);
  }
  try {
    await mkdir(packageRoot);
    await cp(path.resolve('resources/vcp-memory/lib'), path.join(packageRoot, 'lib'), { recursive: true });
    await copyFile(path.join(staged, 'package.json'), path.join(packageRoot, 'package.json'));
    await cp(path.join(staged, 'upstream'), path.join(packageRoot, 'upstream'), { recursive: true });
    for (const name of ['node_modules', 'references', 'scripts']) {
      await symlink(path.join(staged, name), path.join(packageRoot, name), 'junction');
    }
    const setup = seconds();
    for (let n = 0; n < count; n += batch) {
      await append('batch1000', primary, n, batch);
      if ((n + batch) % syncEvery === 0 || n + batch === count) {
        await read('index', primary, n + batch - 1, true);
        report('indexed', { count: n + batch, elapsed: seconds() });
      }
    }
    const indexed = seconds();
    await append('secondDomain', other, 0, page);
    await read('indexOther', other, 0, true);
    await Promise.all([absent(other, marker(0)), absent(primary, marker(0, other))]);
    for (const [index, [keyword]] of subjects.entries()) {
      for (const method of ['DeepMemo', 'TopicMemo'] as const) {
        const args = method === 'DeepMemo' ? { keyword, limit: 2, windowSize: 1 } : { topic_id: topic(index * page), query: keyword, limit: 2 };
        const result = await timed('chinese.' + method, () => service.readScoped(primary, method, args)) as {
          available: boolean; records: { content: string; sourceMessageIds: string[] }[];
        };
        assert(result.available && result.records.some(row => row.content.includes(keyword)), method + ' missing ' + keyword);
        for (const row of result.records) {
          const source = message(Number(row.sourceMessageIds[0]!.slice(4)));
          assert.equal(row.content, source.content);
        }
      }
    }
    for (let j = 0; j < 40; j++) {
      const i = j * 7919 % count;
      await read('serial', primary, i, true);
      await read('serial', primary, i, false);
      if (j < 12) {
        await read('nativeTool', primary, i, true, true);
        await read('nativeTool', primary, i, false, true);
      }
    }
    const serial = seconds();
    // Check every topic through paginated native metadata and source-verified opening turns.
    const catalog = new Set<string>();
    for (let offset = 0; offset < count / page; offset += 30) {
      const result = await timed('catalog.TopicMemo', () => service.readScoped(primary, 'TopicMemo', { offset, limit: 30 })) as {
        available: boolean; nextOffset?: number; records: { topicId: string; seq: number; content: string }[];
      };
      assert(result.available);
      assert.equal(result.nextOffset, offset + 30 < count / page ? offset + 30 : undefined);
      for (const row of result.records) {
        const i = Number(row.topicId.slice(4)) * page;
        assert(i >= 0 && i < count && row.seq === 1 && row.content === message(i).content);
        catalog.add(row.topicId);
      }
    }
    assert.equal(catalog.size, count / page);
    for (let round = 0; round < 4; round++) {
      await Promise.all(Array.from({ length: 32 }, (_, j) => read('burst32', primary, (round * 32 + j) * 2347 % count, j % 2 === 0)));
    }
    const burst = seconds();
    // Eight outstanding callers, two real domains. Each domain keeps its production FIFO.
    for (let j = 0; j < live; j++) {
      const i = j * 3571 % count;
      await Promise.all([append('mixed.single', primary, count + j, 1),
        read('mixed', primary, count + j, true), read('mixed', primary, i, false), read('mixed', primary, i, true),
        read('mixed', primary, count + j, false), read('mixedOther', other, j, true),
        read('mixedOther', other, j, false), read('mixedOther', other, page - j - 1, false)]);
    }
    const mixed = seconds();
    await service.close();
    const disk = verifyDisk(root, primary, count + live) + verifyDisk(root, other, page);
    service = start();
    await Promise.all([read('restart', primary, count + live - 1, true), read('restartOther', other, 0, false)]);
    await append('replay', primary, 0, batch, true);
    const removed = 41;
    const id = message(removed).id;
    const receipt = await timed('withdraw', () => service.withdrawSources(primary, {
      mode: 'isolated-chat-message', sourceEventIds: [], sourceMessageIds: [id],
    }));
    assert(receipt.withdrawn && receipt.sourceMessageIds.includes(id));
    await append('replayWithdrawn', primary, removed, 1, true);
    await absent(primary, marker(removed));
    const after = await timed('afterWithdrawal.TopicMemo', () => service.readScoped(primary, 'TopicMemo', {
      topic_id: topic(removed), startSeq: removed + 1, endSeq: removed + 1,
    })) as { available: boolean; records: { content: string; sourceMessageIds: string[] }[] };
    assert(after.available && after.records.length === 1 && after.records[0]?.content === message(removed + 1).content);
    assert.deepEqual(after.records[0].sourceMessageIds, [message(removed + 1).id]);
    await read('survivor', primary, removed - 1, false);
    await read('survivor', other, removed, true);
    await service.close();
    assert.equal(verifyDisk(root, primary, count + live, removed) + verifyDisk(root, other, page), disk - 1);
    report('verified', { count, syncEvery, live, secondary: page, days: count / page, disk, withdrawn: 1,
      inputBytes, minChars, maxChars, cumulativeSeconds: { setup, indexed, serial, burst, mixed, total: seconds() } });
  } finally {
    await service.close();
    const metrics = Object.fromEntries(Array.from(samples, ([label, values]) => {
      values.sort((a, b) => a - b);
      const percentile = (p: number) => +values[Math.ceil(values.length * p) - 1]!.toFixed(2);
      return [label, { n: values.length, p50: percentile(.5), p95: percentile(.95), max: percentile(1) }];
    }));
    report('latencyMs', metrics);
    assert(path.dirname(temp) === path.resolve(tmpdir()) && path.basename(temp).startsWith('wlb-history-load-'));
    removeOwnedDirectorySync(temp);
  }
}, 600000);
