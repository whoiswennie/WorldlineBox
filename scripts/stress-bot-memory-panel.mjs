/* global document, window, requestAnimationFrame, PointerEvent, WheelEvent, HTMLInputElement */
// From the project root: node scripts/stress-bot-memory-panel.mjs [--large]
// Production renderer, isolated hidden Electron, no server, application main, or real memory service.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { build } from 'vite';
import { _electron } from 'playwright';

function fixture(size, count, steps) {
  const topics = ['石桥关卡初稿', '桥面碰撞修正', '角色落地动画', '首次试玩记录', '镜头跟随调优', '水面反光调整'];
  const root = { id: 'm', kind: 'message', title: '本轮对话', date: '2026-06-28T09:30:00Z' };
  const stages = Array.from({ length: steps }, (_, i) => ({
    id: 's' + i, kind: i === 0 ? 'passive' : i === 1 ? 'thread' : 'tool',
    title: i === 0 ? '被动召回' : i === 1 ? '记忆脉络' : '语义查询', count: 0, status: 'ok',
    ...(i > 1 && { seq: i - 1, query: topics[i % topics.length] + ' 第' + (i - 1) + '轮', activity: 'semantic' }),
  }));
  const notes = Array.from({ length: size - steps - 1 }, (_, i) => ({
    id: 'd' + i, kind: 'note', title: topics[i % topics.length] + ' · 第' + (i + 1) + '次测试',
    noteId: (i + 1).toString(16).padStart(64, '0'), citations: [],
    tags: ['关卡设计', topics[i % topics.length], i % 2 ? '反馈' : '原型'],
    date: new Date(Date.UTC(2021, 0, 1, 4 * i)).toISOString(),
    excerpt: '从溪流右岸出发，角色落在桥面时出现短暂停顿。复测后决定降低镜头跟随速度，保留水面反光。',
  }));
  notes.at(-1).excerpt += '最后的验收暗号是白鹭归舟。';
  const edges = stages.map(step => ({ from: root.id, to: step.id, kind: step.seq ? 'queried' : 'retrieved' }));
  // Multiple attested sources per diary. Each call has its own rank, text and score.
  for (let i = 0; edges.length < count; i++) {
    const j = i % notes.length;
    const step = stages[(j + Math.floor(i / notes.length)) % steps];
    const note = notes[j], rank = ++step.count;
    edges.push({ from: step.id, to: note.id, kind: step.seq ? 'queried' : 'retrieved' });
    note.citations.push({ kind: step.kind, seq: step.seq, rank, score: 1 / (1 + rank / 100),
      matchedTags: note.tags.slice(0, 2), excerpt: (step.query ?? step.title) + '，命中第' + rank + '条。' + note.excerpt });
  }
  return { root: root.id, nodes: [root, ...stages, ...notes], edges, recorded: true, toolsRecorded: true,
    partial: false, revision: String(size), query: '石桥关卡从原型到可玩版本，修正了哪些问题？' };
}

// Executes inside Chromium. Include a structured clone of the projected graph in open time.
async function exercise(size) {
  const graph = window.fixture(...size);
  const all = selector => [...document.querySelectorAll(selector)];
  const get = selector => document.querySelector(selector);
  const click = selector => get(selector).click();
  const check = (ok, reason) => { if (!ok) throw Error(reason); };
  const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve(performance.now())));
  const ready = async (label, action, predicate) => {
    const start = performance.now();
    action();
    while (!predicate()) {
      check(performance.now() - start < 6500, 'Timeout at ' + label + '\n' + document.body.innerText.slice(0, 480));
      await frame();
    }
    return (await frame()) - start;
  };
  const stats = async action => {
    const samples = [];
    let last = await frame();
    for (let i = 1; i <= 40; i++) {
      action(i);
      const now = await frame();
      samples.push(now - last);
      last = now;
    }
    samples.sort((a, b) => a - b);
    return { frames: samples.length, p50: samples[19], p95: samples[37], max: samples.at(-1),
      above33ms: samples.filter(n => n > 100 / 3).length };
  };
  const gestures = async tree => {
    const surface = get(tree ? '.bmt-chart' : '.bmm-surface canvas, .bmm-plane');
    const rect = surface.getBoundingClientRect();
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    const camera = () => tree ? get('.bmt-plane').style.transform : surface.getAttribute('viewBox') ??
      surface.dataset.center + '@' + surface.dataset.scale;
    const pointer = (type, i) => surface.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      clientX: x + i * 5, clientY: y + Math.sin(i / 6) * 45,
    }));
    const settle = async () => {
      await new Promise(resolve => setTimeout(resolve, 150));
      await frame();
    };
    const initial = camera();
    pointer('pointerdown', 0);
    const drag = await stats(i => pointer('pointermove', i));
    pointer('pointerup', 40);
    await settle();
    const moved = camera();
    check(initial !== moved && !get('.bmt-drawer'), 'Drag did not move camera or opened a dialog');
    const zoom = await stats(i => surface.dispatchEvent(new WheelEvent('wheel', {
      deltaY: i <= 26 ? -54 : 35, clientX: x, clientY: y, bubbles: true, cancelable: true,
    })));
    await settle();
    check(camera() !== moved, 'Wheel did not zoom');
    await ready('reset view', () => click(tree ? '.bmt-lens button:nth-child(2)' : '.bmm-zoom button:nth-child(2)'),
      () => tree ? camera().includes('scale(1)') : camera() === initial);
    return { drag, zoom };
  };
  const nodes = graph.nodes.length, edges = graph.edges.length;
  const notes = graph.nodes.filter(n => n.kind === 'note'), tail = notes.at(-1);
  const calls = graph.nodes.filter(n => n.kind === 'tool');
  const result = { nodes, edges, entries: notes.length, calls: calls.length };
  result.open = await ready('lineage', () => window.mount(graph), () => get('[data-cell="run/s2"]'));
  result.treeCells = all('.bmt-chart [data-cell]').length;
  check(result.treeCells <= 40 && !get('.bmm-plane, .bmm-surface'), 'Opening view exceeded its budget');
  check(get('.bmt-meta').innerText.includes(notes.length + ' 篇日记'), 'Wrong lineage count');
  result.tree = await gestures(true);
  result.results = await ready('query details', () => click('[data-cell="run/s2"]'), () => get('.bmq-hit'));
  check(all('.bmq-query').length === calls.length && all('.bmq-hit').length === 3, 'Query list or first page truncated');
  const last = calls.at(-1);
  await ready('last call', () => all('.bmq-query').at(-1).click(), () => get('.bmq-snippet')?.textContent.includes(last.query));
  await ready('more results', () => click('.bmq-more'), () => all('.bmq-hit').length === Math.min(last.count, 15));
  const first = notes.find(note => note.citations.some(c => c.seq === last.seq && c.rank === 1));
  check(get('.bmq-byline strong').textContent === first.title, 'Results are out of rank order');
  await ready('citation', () => click('.bmq-hit'), () => get('.bmq-actions small')?.textContent.includes('0.9901'));
  click('.bmq-actions button');
  check(window.destination.join('/') === 'alice/archive/' + first.noteId, 'Diary shortcut opened the wrong entry');
  await ready('back', () => click('.bmt-drawer > button'), () => !get('.bmt-drawer'));

  const full = () => get('.bmm-status small')?.textContent === nodes + ' 个节点 · ' + edges + ' 条关联';
  result.sources = await ready('sources', () => click('.bmt-search'), () => get('.bms-open'));
  check(all('.bms-list li').length < 38 && Number(get('.bms-list li').getAttribute('aria-setsize')) === notes.length,
    'Source list not virtualized or missing entries');
  check(get('.bms-preview').innerText.includes('命中第1条'), 'No result preview in source comparison');
  await ready('source to step', () => click('.bms-path button'), () => get('.bmm-timeline [aria-pressed=true]'));
  check(get('.bmm-timeline [aria-pressed=true] small').innerText.includes('命中第1条') &&
    get('.bmm-returned .bmq-snippet').textContent.includes('被动召回'), 'Wrong evidence or missing call preview');
  await ready('select root', () => click('.bmm-timeline button'), () => get('.bmm-timeline [data-step="m"][aria-pressed=true]'));
  await ready('source comparison', () => click('[data-view="sources"]'), () => get('.bms-open'));
  result.allLinks = await ready('graph', () => click('[data-view="graph"]'),
    () => full() && get('.bmm-surface canvas[data-scale], .bmm-plane [data-cell]'));
  result.renderer = get('.bmm-surface canvas') ? 'canvas' : 'svg';
  result.graph = await gestures(false);
  const search = text => {
    const input = get('.bmm-filter-input input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  result.byType = await ready('diary filter', () => click('.bmm-filter-types [aria-label="日记"]'),
    () => get('.bmm-filter-summary span')?.textContent.includes('日记 ' + notes.length + ' 篇'));
  result.search = await ready('keyword search', () => search('白鹭归舟 关卡设计'),
    () => get('.bmm-filter-nav span')?.textContent === '匹配 1');
  result.details = await ready('next match', () => click('[aria-label="下一处匹配"]'),
    () => get('.bmm-details h3')?.textContent === tail.title);
  click('.bmm-excerpt summary');
  click('.bmm-cites summary');
  check(get('.bmm-excerpt[open] p').innerText === tail.excerpt &&
    all('.bmm-cites[open] > div').length === tail.citations.length, 'Missing source or citation');
  await ready('no matches', () => search('并不存在的彩虹石桥'), () =>
    get('.bmm-filter-nav span')?.textContent === '无匹配' && get('[aria-label="下一处匹配"]').disabled);
  await ready('reset filters', () => click('.bmm-filter-reset'), () => full() && !get('.bmm-filter-nav'));
  result.timeline = await ready('timeline', () => click('[data-view="timeline"]'), () => get('.bmm-scroll li'));
  const rows = () => all('.bmm-scroll li');
  await ready('steps', () => click('[aria-label="本轮步骤"]'),
    () => Number(rows()[0]?.getAttribute('aria-setsize')) === nodes - notes.length);
  await ready('diaries', () => click('[aria-label="日记与经历"]'),
    () => Number(rows()[0]?.getAttribute('aria-setsize')) === notes.length);
  const scroller = get('.bmm-scroll');
  scroller.scrollTop = 0;
  await frame();
  await frame();
  const distance = scroller.scrollHeight - scroller.clientHeight;
  check(distance > 0, 'No timeline overflow');
  result.scroll = await stats(i => { scroller.scrollTop = distance * i / 40; });
  await ready('final diary', () => {}, () => rows().at(-1)?.querySelector('strong')?.textContent === tail.title);
  result.domRows = rows().length;
  check(result.domRows < 40 && Number(rows().at(-1).getAttribute('aria-posinset')) === notes.length,
    'Missing final row or unbounded timeline');
  await ready('timeline details', () => rows().at(-1).querySelector('button').click(),
    () => get('.bmm-details h3')?.textContent === tail.title);
  result.returnToTree = await ready('lineage again', () => click('[data-view="tree"]'), () => get('.bmt-chart [data-cell]'));
  return result;
}

const tools = path.resolve('.tools');
await fs.mkdir(tools, { recursive: true });
const run = await fs.mkdtemp(path.join(tools, 'memory-panel-stress-'));
const root = path.join(run, 'fixture');
console.log(run);
await fs.mkdir(root);
await fs.writeFile(path.join(root, 'index.html'), `<!doctype html><meta charset="UTF-8">
<style>html,body,#host{height:100%;margin:0;background:#f7f7f8;--shell-toolbar-height:0px}</style>
<div id="host" class="bot-workspace bot-atmosphere"></div><script type="module" src="./entry.jsx"></script>`);
await fs.writeFile(path.join(root, 'entry.jsx'), `
import {createRoot} from 'react-dom/client';
import '../../../src/renderer/companion-bot/bot-workspace.css';
import '../../../src/renderer/companion-bot/bot-atmosphere.css';
import {BotMessageMemoryPanel} from '../../../src/renderer/companion-bot/BotMessageMemoryPanel';
const root = createRoot(document.getElementById('host'));
// Build fixtures before measuring and within the renderer so the automation protocol
// never serializes an entire graph or contributes retained fixture strings to V8.
window.fixture = ${fixture};
window.mount = graph => {
  window.destination = [];
  const api = {onEvent: () => () => {}, request: async input => {
    if (input.type !== 'memory.graph') throw Error(input.type);
    const memory = structuredClone(graph);
    graph = undefined;
    return {ok: true, memory};
  }};
  root.render(<BotMessageMemoryPanel api={api} conversationId="offline" messageId={graph.revision}
    companions={[{id:'alice',name:'小桥',createdAt:'2025-01-01'}]} locale="zh-CN"
    onOpenMemory={(...args) => {window.destination = args.slice(0,3)}} onClose={() => root.render(null)} />);
};`);
await build({ root, configFile: false, envFile: false, publicDir: false, base: './', logLevel: 'error',
  build: { cssTarget: 'chrome130' } });
const main = path.join(run, 'fixture.cjs');
await fs.writeFile(main, `
const {app,BrowserWindow} = require('electron');
app.setPath('userData', __dirname);
let win;
app.whenReady().then(async () => {
  win = new BrowserWindow({show: false, width: 1280, height: 860, useContentSize: true,
    webPreferences: {sandbox: true, offscreen: true, contextIsolation: true, backgroundThrottling: false}});
  win.webContents.session.webRequest.onBeforeRequest((request, callback) =>
    callback({cancel: !/^(file|data|about):/.test(request.url)}));
  await win.loadFile(__dirname + '/fixture/dist/index.html');
});`);
const sizes = [[24, 40, 4], [250, 960, 12], [5000, 12000, 48]];
if (process.argv.includes('--large')) sizes.push([10000, 30000, 72]);
const app = await _electron.launch({
  args: [main, '--user-data-dir=' + run, '--disable-gpu', '--disable-background-networking'],
  executablePath: createRequire(import.meta.url)('electron'), timeout: 20000,
});
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => typeof window.mount === 'function', null, { timeout: 10000 });
  const runtime = await app.evaluate(() => ({ electron: process.versions.electron, chromium: process.versions.chrome }));
  const report = { mode: 'Vite production, hidden offscreen Electron, GPU disabled, synthetic Chinese projection',
    timing: 'ms to rAF after target DOM, including graph clone for open. Input samples are rAF intervals.',
    memory: 'V8 heap MiB after forced GC before mount, on return to tree and after closing. Not peak RSS.',
    cpu: os.cpus()[0].model, platform: process.platform, ...runtime,
    viewport: await page.evaluate(() => [window.innerWidth, window.innerHeight, window.devicePixelRatio]), cases: [] };
  const session = await page.context().newCDPSession(page);
  const heap = async () => {
    await session.send('HeapProfiler.collectGarbage');
    return (await session.send('Runtime.getHeapUsage')).usedSize / 2 ** 20;
  };
  const json = obj => JSON.stringify(obj, (_, n) => typeof n === 'number' ? Number(n.toFixed(2)) : n, 2);
  for (const size of sizes) {
    const before = await heap();
    const result = await page.evaluate(exercise, size);
    const open = await heap();
    await page.locator('[aria-label="关闭消息记忆"]').click();
    await page.waitForSelector('.bmm-panel', { state: 'detached' });
    result.heapMiB = { before, open, closed: await heap() };
    // Repeat full mounts, not state refreshes, and sample GC after each unmount.
    result.reopen = [];
    for (let i = 0; i < 5; i++) {
      const elapsed = await page.evaluate(async size => {
        const graph = window.fixture(...size);
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        const start = performance.now();
        window.mount(graph);
        while (!document.querySelector('[data-cell="run/s2"]')) {
          if (performance.now() - start > 6500) throw Error('Reopen timed out');
          await frame();
        }
        await frame();
        const elapsed = performance.now() - start;
        document.querySelector('[aria-label="关闭消息记忆"]').click();
        await frame();
        await frame();
        if (document.querySelector('.bmm-panel')) throw Error('Panel did not unmount');
        return elapsed;
      }, size);
      result.reopen.push({ ms: elapsed, closedMiB: await heap() });
    }
    if (errors.length) throw Error(errors.join('\n'));
    report.cases.push(result);
    console.log(json(result));
    await fs.writeFile(path.join(run, 'report.json'), json(report) + '\n');
  }
} finally {
  await app.close();
}
