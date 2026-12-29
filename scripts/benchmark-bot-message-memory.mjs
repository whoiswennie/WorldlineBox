/* global document, window, requestAnimationFrame, innerWidth, innerHeight, devicePixelRatio, PointerEvent, WheelEvent, KeyboardEvent */
// Run from the repository root with node scripts/benchmark-bot-message-memory.mjs [output-dir].
// Synthetic records, isolated user data, local Vite renderer only. No application services.
// rAF intervals include renderer work and scheduling; they are not hardware display timings.
import { createServer } from 'vite';
import { _electron } from 'playwright';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const tmp = await fs.mkdtemp(path.resolve(os.tmpdir(), 'wlb-panel-check-'));
const base = path.resolve(process.argv[2] || '.tools/vcp-river-1228');
const entry = path.resolve('src/renderer/companion-bot/panel-demo.tsx').replaceAll('\\', '/');
const source = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import './bot-workspace.css';
import './bot-atmosphere.css';
import {BotMessageMemoryPanel} from './BotMessageMemoryPanel';

import { arrange } from './bot-memory-graph-layout';
import { buildGraphLayer } from './BotMessageMemoryCanvas';
const root = createRoot(document.getElementById('host'));
const names = ['石桥关卡初稿', '桥面碰撞修正', '角色落地动画', '首次试玩记录', '镜头跟随调优', '水面反光调整'];
let graph;
window.fixture = (n, count) => {
  const nodes = [{id:'m', kind:'message', title:'本轮对话', date:'2026-06-28T09:30:00Z'}], edges = [];
  const stages = Math.max(3, Math.min(48, Math.floor(n/12))), notes = n - stages - 1;
  for (let s = 0; s < stages; s++) {
    nodes.push({id:'s'+s, kind:['passive','thread','tool'][Math.min(s,2)],
      title:['被动召回','记忆脉络','语义查询'][Math.min(s,2)], seq:s>=2?s-1:undefined, query:names[s%names.length]});
    edges.push({from:'m', to:'s'+s, kind:s < 2 ? 'retrieved' : 'queried'});
  }
  for (let i = 0; i < notes; i++) nodes.push({id:'n'+i, kind:'note', title:names[i%names.length]+(i>=6?' · '+i:''),
    date: new Date(Date.UTC(2024,0,1+Math.min(i,5)*5)+i*14400000).toISOString(), tags:[names[i%names.length]]});
  for (let i = 0; edges.length < count; i++) {
    const j = i % notes, s = (Math.floor(j*stages/notes) + Math.floor(i/notes)) % stages;
    edges.push({from:'s'+s,to:'n'+j,kind:'retrieved'});
  }
  graph = {root:'m',nodes,edges,partial:false,recorded:true,toolsRecorded:true,revision:String(n),query:'石桥关卡如何从原型演变到可玩版本？'};
  return notes;
};
const api = { onEvent(){return ()=>{}}, async request(){return {ok:true,memory:graph}} };
window.mount = (locale = 'zh-CN') => root.render(<BotMessageMemoryPanel key={graph.revision} api={api}
  conversationId='fixture' messageId={graph.revision} companions={[{id:'alice',name:'小桥',createdAt:'2026-12-01'}]}
  locale={locale} onOpenMemory={()=>{}} onClose={()=>{}} />);
window.sample = (locale) => {
  const nodes=[{id:'m',kind:'message',title:'本轮对话',date:'2026-03-08T07:20:00Z'}], edges=[];
  const add=(id,kind,title,extra={})=>nodes.push({id,kind,title,...extra});
  const link=(from,to,kind='retrieved')=>edges.push({from,to,kind});
  names.forEach((title,i)=>add('n'+i,'note',title,{date:['2026-01-16','2026-01-20','2026-01-23','2026-02-11','2026-02-14','2026-02-19'][i]}));
  Object.assign(nodes[1],{noteId:'1'.repeat(64),tags:['石桥','关卡设计'],excerpt:'关卡初稿中，玩家从溪流右岸出发，通过石桥抵达对岸。',
    citations:[{kind:'passive',rank:1},{kind:'thread',probeOrder:2}]});
  add('a','passive','被动召回',{count:2}); link('m','a'); link('a','n0'); link('a','n4');
  add('b','thread','记忆脉络',{count:3}); link('m','b'); link('b','n0'); link('b','n1'); link('b','n3');
  edges.push({from:'n0',to:'n1',kind:'expanded',via:'b'},{from:'n1',to:'n3',kind:'expanded',via:'b'});
  add('c','tool','语义查询',{seq:1,status:'ok',query:'桥面碰撞'}); link('m','c','queried'); link('c','n1','queried'); link('c','n2','queried');
  add('d','tool','阅读日记',{seq:2,status:'ok',activity:'read'}); link('m','d','queried'); link('d','n3','queried'); link('c','d','followed');
  add('e','write','更新日记',{seq:3,status:'ok'}); link('m','e','written'); link('e','n5','written'); link('d','e','followed');
  add('f','suggestion','校准建议',{seq:4,status:'ok'}); link('m','f','proposed'); link('e','f','followed');
  add('g','dream','梦境',{date:'2026-03-10'}); link('n0','g','related');
  add('h','review','日记整理',{date:'2026-03-11'}); link('g','h','derived');
  add('i','tag','石桥'); link('n0','i','tagged'); link('n3','i','tagged');
  add('j','tag','关卡设计'); link('n0','j','tagged'); link('n3','j','tagged');
  graph={root:'m',nodes,edges,partial:false,recorded:true,toolsRecorded:true,revision:'sample-'+locale,
    query:locale==='en'?'How did the bridge level change during playtesting?':'石桥关卡从初稿到试玩，做过哪些调整？'};
  window.mount(locale);
};
window.layout = () => {
  const start=performance.now(), plan=arrange(graph), ms=performance.now()-start;
  if(plan.queue.length!==graph.nodes.length || plan.links.length!==graph.edges.length) throw Error('Unverified fixture');
  return ms;
};
window.finalTitle = () => graph.nodes.at(-1).title;
window.bubble = scale => {
  let span=112;
  while(span*scale<38) span*=2;
  return buildGraphLayer(arrange(graph),span).points.find(d=>d.size>1);
};
`;
const html =
  "<!doctype html><meta charset='UTF-8'><style>html,body,#host{height:100%;margin:0;background:light-dark(#f7f7f8,#1c1d21);--shell-toolbar-height:0px;}</style><div id='host' class='bot-workspace bot-atmosphere'></div><script type='module' src='/panel-demo.tsx'></script>";
let app, server;
try {
  await fs.mkdir(base, { recursive: true });
  server = await createServer({
    configFile: false,
    optimizeDeps: {
      noDiscovery: true,
      include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-dev-runtime', 'react/jsx-runtime'],
    },
    cacheDir: path.join(tmp, 'vite'),
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null, fs: { allow: [process.cwd(), tmp] } },
    plugins: [
      {
        name: 'panel-demo',
        enforce: 'pre',
        resolveId(n) {
          if (n === '/panel-demo.tsx') return entry;
        },
        load(n) {
          if (n === entry) return source;
        },
        configureServer(s) {
          s.middlewares.use('/panel-visual', (_req, res) => {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(html);
          });
        },
      },
    ],
  });
  await server.listen();
  const url = server.resolvedUrls.local[0] + 'panel-visual';
  const main = path.join(tmp, 'app.cjs');
  await fs.writeFile(
    main,
    "const {app,BrowserWindow}=require('electron'); app.setPath('userData',__dirname);let win;app.whenReady().then(()=>{win=new BrowserWindow({show:false,width:1280,height:860,webPreferences:{contextIsolation:true,backgroundThrottling:false,offscreen:true}});win.loadURL(" +
      JSON.stringify(url) +
      ');})',
  );
  app = await _electron.launch({
    args: [main, '--user-data-dir=' + tmp, '--disable-gpu'],
    executablePath: require('electron'),
    timeout: 15000,
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (error) => console.error(String(error)));

  const report = {
    platform: process.platform,
    arch: process.arch,
    cpu: os.cpus()[0].model,
    memoryGiB: Math.round(os.totalmem() / 2 ** 30),
    node: process.version,
    runtime: await app.evaluate(() => ({ electron: process.versions.electron, chrome: process.versions.chrome })),
    mode: 'Vite dev, isolated hidden offscreen Electron, --disable-gpu, synthetic in-process reply',
    timing:
      'ms; firstView from React mount to next rAF after default view ready, fullView from Sources through the graph switch to next rAF after SVG/canvas ready, layout isolated 7 runs; gesture stats are rAF intervals during input',
    cases: [],
  };
  const capture = async (name) => {
    await page.waitForTimeout(140);
    const image = await app.evaluate(async ({ BrowserWindow }) =>
      (
        await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })
      ).toDataURL(),
    );
    if (!image.startsWith('data:image/png;')) throw Error('Capture failed');
    await fs.writeFile(path.join(base, 'memory-panel-' + name + '.png'), Buffer.from(image.split(',')[1], 'base64'));
  };
  await page.waitForFunction(() => typeof window.fixture === 'function');
  for (const [nodes, edges] of [
    [10, 10],
    [150, 392],
    [250, 1600],
    [5000, 12000],
  ]) {
    const mounted = await page.evaluate(
      async ([nodes, edges]) => {
        const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
        const entries = window.fixture(nodes, edges);
        const prior = document.querySelector('.bmt-tree');
        const start = performance.now();
        window.mount();
        while (document.querySelector('.bmt-tree') === prior || !document.querySelector('.bmt-chart [data-cell]')) {
          if (performance.now() - start > 5000) throw Error('Graph mount timed out');
          await frame();
        }
        await frame();
        const firstView = performance.now() - start;
        const visibleCells = document.querySelectorAll('.bmt-chart [data-cell]').length;
        if (visibleCells > 40 || document.querySelector('.bmm-plane, .bmm-surface, .bmm-query')) throw Error('Unbounded opening view');
        return { nodes, edges, entries, firstView, visibleCells };
      },
      [nodes, edges],
    );
    await capture(nodes === 10 ? 'tree' : 'tree-' + nodes);
    if (nodes === 5000) {
      const stage = page.locator('.bmt-chart');
      const screen = await stage.boundingBox();
      const plane = page.locator('.bmt-plane');
      await page.mouse.move(screen.x + 35, screen.y + 38);
      await page.mouse.wheel(0, -160);
      await page.waitForFunction(() => document.querySelector('.bmt-plane').style.transform.includes('scale(1.'));
      const before = await plane.evaluate(el => el.style.transform);
      await page.mouse.down();
      await page.mouse.move(screen.x + 125, screen.y + 68, { steps: 8 });
      await page.mouse.up();
      await page.waitForFunction(start => document.querySelector('.bmt-plane').style.transform !== start, before);
      await page.locator('.bmt-lens button').nth(1).click();
      await page.waitForFunction(() => document.querySelector('.bmt-plane').style.transform.includes('scale(1)'));
      if (await page.locator('.bmt-drawer').count()) throw Error('Dragging opened an entry');
    }
    const initial = await page.evaluate(async (mounted) => {
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const start = performance.now();
      document.querySelector('.bmm-modes button[data-view="sources"]').click();
      while (!document.querySelector('.bmm-switch[data-view="graph"]')) {
        if (performance.now() - start > 5000) throw Error('Source view mount timed out');
        await frame();
      }
      document.querySelector('.bmm-switch[data-view="graph"]').click();
      while (!document.querySelector('.bmm-surface canvas[data-scale],.bmm-plane [data-cell]')) {
        if (performance.now() - start > 5000) throw Error('Full graph mount timed out');
        await frame();
      }
      await frame();
      const fullView = performance.now() - start;
      const canvas = document.querySelector('.bmm-surface canvas');
      const details = {
        ...mounted,
        fullView,
        renderer: canvas ? 'canvas' : 'svg',
        viewport: [innerWidth, innerHeight],
        dpr: devicePixelRatio,
        fitGroups: Number(canvas?.dataset.groups ?? mounted.nodes),
      };
      const samples = Array.from({ length: 7 }, () => window.layout()).sort((a, b) => a - b);
      return { ...details, layoutMedian: samples[3], layoutMax: samples[6] };
    }, mounted);
    await capture(nodes + '-overview');
    const gestures = await page.evaluate(async () => {
      const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(performance.now())));
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const settle = async () => {
        await wait(160);
        await frame();
        await frame();
      };
      const stats = async (action, count = 36) => {
        const times = [];
        let last = await frame();
        for (let i = 0; i < count; i++) {
          action(i);
          const next = await frame();
          times.push(next - last);
          last = next;
        }
        times.sort((a, b) => a - b);
        return {
          frames: times.length,
          p50: times[Math.floor(count * 0.5)],
          p95: times[Math.ceil(count * 0.95) - 1],
          max: times.at(-1),
        };
      };
      const canvas = document.querySelector('.bmm-surface canvas');
      const surface = canvas ?? document.querySelector('.bmm-plane'),
        viewport = canvas?.parentElement ?? surface;
      const rect = viewport.getBoundingClientRect(),
        x = rect.left + rect.width / 2,
        y = rect.top + rect.height / 2;
      const pointer = (type, dx = 0, dy = 0) =>
        surface.dispatchEvent(
          new PointerEvent(type, {
            pointerId: 1,
            buttons: type === 'pointerup' ? 0 : 1,
            button: 0,
            bubbles: true,
            cancelable: true,
            clientX: x + dx,
            clientY: y + dy,
          }),
        );
      const camera = () =>
        canvas ? canvas.dataset.center + '@' + canvas.dataset.scale : surface.getAttribute('viewBox');
      const fit = () => document.querySelectorAll('.bmm-zoom button')[1].click();
      const initial = camera();
      let drilled = false;
      if (canvas && Number(canvas.dataset.scale) < 0.18) {
        const scale = Number(canvas.dataset.scale),
          bubble = window.bubble(scale);
        if (!bubble) throw Error('No count bubble');
        pointer('pointerdown', bubble.x * scale, bubble.y * scale);
        pointer('pointerup', bubble.x * scale, bubble.y * scale);
        await settle();
        drilled = Number(canvas.dataset.scale) > scale;
        if (!drilled) throw Error('Bubble did not expand');
        fit();
        await settle();
      }
      pointer('pointerdown');
      const pan = await stats((i) => pointer('pointermove', i * 8, Math.sin(i / 8) * 55));
      pointer('pointerup', 280, 0);
      await settle();
      const moved = camera();
      if (initial === moved) throw Error('Pan did not move the viewport');
      const zoom = await stats((i) =>
        surface.dispatchEvent(
          new WheelEvent('wheel', {
            deltaY: i < 24 ? -62 : 42,
            clientX: x + 28,
            clientY: y + 20,
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      await settle();
      if (camera() === moved) throw Error('Zoom did not move the viewport');
      fit();
      await settle();
      if (camera() !== initial) throw Error('Fit did not restore overview');
      const start = performance.now();
      (canvas ?? surface.querySelector('[aria-pressed=true]')).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      );
      const ready = async (predicate) => {
        const timeout = performance.now() + 3000;
        while (!predicate()) {
          if (performance.now() > timeout) throw Error('Selection failed to update');
          await frame();
        }
      };
      await ready(() => document.querySelector('.bmm-details h3').textContent === '被动召回');
      document.querySelector('.bmm-locate').click();
      await ready(() => camera() !== initial);
      const locate = performance.now() - start;
      const visible = Number(canvas?.dataset.drawn ?? surface.querySelectorAll('[data-cell]').length);
      const focusedLines = Number(canvas?.dataset.lines ?? surface.querySelectorAll('[data-edge]').length);
      if (canvas && focusedLines > 6) throw Error('Dense view exceeded the visible branch budget');
      return { pan, zoom, locate, drilled, visible, focusedLines };
    });
    await capture(nodes + '-located');
    const search = await page.evaluate(async () => {
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const input = document.querySelector('.bmm-filter-input input'),
        text = window.finalTitle();
      const canvas = document.querySelector('.bmm-surface canvas'),
        before = canvas?.dataset.center;
      const start = performance.now();
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, text);
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
      await frame();
      document.querySelector('[aria-label="下一处匹配"]').click();
      while (
        document.querySelector('.bmm-details h3').textContent !== text ||
        (canvas && canvas.dataset.center === before)
      ) {
        if (performance.now() - start > 3000) throw Error('Search missed the final diary entry');
        await frame();
      }
      const elapsed = performance.now() - start;
      document.querySelector('.bmm-filter-reset').click();
      await frame();
      return elapsed;
    });
    const timeline = await page.evaluate(async (entries) => {
      const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(performance.now())));
      const start = performance.now();
      document.querySelector('.bmm-modes button[data-view="timeline"]').click();
      await frame();
      document.querySelector('[aria-label="日记与经历"]').click();
      await frame();
      await frame();
      const scroller = document.querySelector('.bmm-scroll'),
        open = performance.now() - start;
      const size = Number(scroller.querySelector('li').getAttribute('aria-setsize'));
      if (size !== entries) throw Error('Missing entries');
      const maxScroll = scroller.scrollHeight - scroller.clientHeight;
      const samples = [];
      let last = await frame();
      if (maxScroll > 0)
        for (let i = 1; i <= 36; i++) {
          scroller.scrollTop = (i * maxScroll) / 36;
          const time = await frame();
          samples.push(time - last);
          last = time;
        }
      await frame();
      await frame();
      const rows = scroller.querySelectorAll('li');
      if (Number(rows[rows.length - 1].getAttribute('aria-posinset')) !== size) throw Error('Last virtual row absent');
      samples.sort((a, b) => a - b);
      return {
        open,
        size,
        domRows: rows.length,
        frames: samples.length,
        p50: samples[18],
        p95: samples[34],
        max: samples.at(-1),
      };
    }, initial.entries);
    if (nodes === 5000) await capture(nodes + '-timeline');
    const result = { ...initial, ...gestures, search, timeline };
    report.cases.push(result);
    console.log(JSON.stringify(result));
  }
  const trimmed = JSON.stringify(
    report,
    (_key, value) => (typeof value === 'number' ? Number(value.toFixed(2)) : value),
    2,
  );
  await fs.writeFile(path.join(base, 'message-graph-bench.json'), trimmed + '\n');
  await page.evaluate(() => window.sample('zh-CN'));
  await page.waitForSelector('[data-cell=n0]');
  await capture('tree-17');
  await page.locator('[data-cell=n0]').click();
  await page.waitForSelector('.bmt-drawer');
  await capture('tree-details');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.bmt-drawer', { state: 'detached' });
  await page.locator('[data-cell=b]').click();
  await page.waitForSelector('[data-cell=n3]');
  await page.waitForSelector('path[data-from=n1][data-to=n3][data-edge=expanded]', { state: 'attached' });
  await capture('tree-thread');
  await page.locator('.bmt-meta button:last-of-type').click();
  await page.locator('.bmt-footer button[aria-pressed]').click();
  await page.waitForSelector('[data-cell=h]');
  await capture('tree-related');
  await page.locator('.bmt-footer button[aria-pressed]').click();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(840, 658));
  await page.waitForFunction(() => innerWidth < 860 && innerHeight < 680);
  await capture('tree-compact');
  const clipped = await page.locator('.bmt-scroll').evaluate(
    (area) => area.scrollWidth > area.clientWidth + 1 || area.scrollHeight > area.clientHeight + 1,
  );
  if (clipped) throw Error('Clipped branches in compact memory tree');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(412, 826));
  await page.waitForFunction(() => innerWidth < 440);
  const checkNarrow = async () => {
    const overflow = await page.evaluate(() => {
      const chart = document.querySelector('.bmt-chart').getBoundingClientRect();
      return Array.from(document.querySelectorAll('.bmt-point, .bmt-caption')).some(el => {
        const r = el.getBoundingClientRect();
        return r.left < chart.left - 1 || r.right > chart.right + 1 || r.top < chart.top - 1 || r.bottom > chart.bottom + 1;
      });
    });
    if (overflow) throw Error('Overflow in narrow memory tree');
  };
  await checkNarrow();
  await capture('tree-mobile-cn');
  await page.evaluate(() => {
    document.documentElement.style.colorScheme = 'dark';
    window.sample('en');
  });
  await page.waitForSelector('[aria-label="Memory lineage"]');
  await checkNarrow();
  await capture('tree-mobile-en');
} finally {
  await app?.close();
  await server?.close();
  if (path.dirname(tmp) === path.resolve(os.tmpdir()) && path.basename(tmp).startsWith('wlb-panel-check-'))
    await fs.rm(tmp, { force: true, recursive: true, maxRetries: 4 });
}
