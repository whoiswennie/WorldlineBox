import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import type { CaptureToolsRequest, WorldlineBoxCaptureToolsApi } from '../../src/shared/capture-tools';
import { electronLaunchEnv, resolveElectronLaunchOptions } from './electron-test-helpers';

function cleanup(profile: string) {
  if (path.dirname(profile) !== path.resolve(tmpdir()) || !path.basename(profile).startsWith('worldlinebox-capture-latency-')) throw Error('Unexpected test profile');
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}

// Measure the real native capture + renderer handshake, with no synthetic image
// or cached desktop. Never write captured desktop pixels to test artifacts.
// eslint-disable-next-line no-empty-pattern
test('screen tools become usable promptly and show only a decoded capture surface', async ({}) => {
  test.setTimeout(120000);
  const profile = mkdtempSync(path.join(tmpdir(), 'worldlinebox-capture-latency-'));
  const application = await electron.launch({ ...resolveElectronLaunchOptions(),
    env: electronLaunchEnv({ WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_HIDE_WINDOW: '1', WORLDLINEBOX_E2E_USER_DATA_PATH: profile }, { gpu: 'hardware' }) });
  try {
    const main = await application.firstWindow();
    await expect(main.locator('[data-application-module="dsh"]')).toHaveAttribute('aria-current', 'page', { timeout: 30000 });
    await application.evaluate(({ app, BrowserWindow, desktopCapturer, ipcMain }) => {
      const trace: Array<Record<string, unknown>> = []; Reflect.set(globalThis, '__captureLatency', trace);
      type Handler = (event: Electron.IpcMainInvokeEvent, request: CaptureToolsRequest) => Promise<unknown>;
      const handlers = Reflect.get(ipcMain, '_invokeHandlers') as Map<string, Handler>;
      const channel = 'worldlinebox:capture-tools:request', handle = handlers.get(channel)!;
      handlers.set(channel, async (event, request) => {
        const start = Date.now(); const cpu = process.cpuUsage();
        const reply = await handle(event, request);
        if (['open', 'surface.ready', 'context'].includes(request.type))
          trace.push({ stage: 'ipc-' + request.type, start, duration: Date.now() - start, mainCpu: process.cpuUsage(cpu) });
        return reply;
      });
      const getSources = desktopCapturer.getSources.bind(desktopCapturer);
      desktopCapturer.getSources = async options => {
        const start = Date.now(); const pending = getSources(options), synchronous = Date.now() - start;
        const result = await pending;
        trace.push({ stage: 'sources', start, synchronous, duration: Date.now() - start, types: options.types, size: options.thumbnailSize }); return result;
      };
      const track = (window: Electron.BrowserWindow) => {
        const start = Date.now();
        // Accumulate timings only. In particular never log a dataURL passed to
        // a boundary, nor a renderer's source or protocol response body.
        const mark = (stage: string, at: number) => trace.push({ stage, window: window.id, start: at, duration: Date.now() - at });
        const load = window.loadFile.bind(window);
        window.loadFile = (...args) => { const at = Date.now(); const promise = load(...args); mark('load-file-call', at); return promise; };
        window.webContents.once('did-start-loading', () => mark('did-start-loading', Date.now()));
        window.webContents.once('dom-ready', () => mark('dom-ready', Date.now()));
        window.webContents.once('did-start-navigation', () => mark('did-start-navigation', Date.now()));
        const bounds = window.setBounds.bind(window);
        window.setBounds = (...args) => { const at = Date.now(); bounds(...args); mark('set-bounds', at); };
        const top = window.setAlwaysOnTop.bind(window);
        window.setAlwaysOnTop = (...args) => { const at = Date.now(); top(...args); mark('always-on-top', at); };
        const show = window.showInactive.bind(window);
        window.showInactive = () => { const at = Date.now(); show(); mark('show-inactive', at); };
        const opacity = window.setOpacity.bind(window);
        window.setOpacity = next => {
          const at = Date.now(); opacity(next);
          trace.push({ stage: 'opacity-' + next, window: window.id, start: at, duration: Date.now() - at });
        };
        const capture = window.webContents.capturePage.bind(window.webContents);
        window.webContents.capturePage = async (...args) => {
          const at = Date.now();
          const pixels = await capture(...args);
          trace.push({ stage: 'compositor-fence', window: window.id, start: at, duration: Date.now() - at });
          return pixels;
        };
        window.webContents.once('did-finish-load', () => trace.push({ stage: 'loaded', start, duration: Date.now() - start }));
        window.once('show', () => {
          if (!/window=(capture-tools|screen-tools-standby)([&#]|$)/.test(window.webContents.getURL())) return;
          trace.push({ stage: 'shown', window: window.id, start, duration: Date.now() - start });
          void window.webContents.executeJavaScript(`({shell:!!document.querySelector('#startup-shell,.startup-host,.startup-screen'),surface:!!document.querySelector('.desktop-screenshot-overlay'),decoded:[...document.querySelectorAll('.desktop-screenshot-surface')].every(i=>i.complete&&i.naturalWidth>0)})`).then(frame => trace.push({ stage: 'first-frame', ...frame }));
        });
      };
      app.on('browser-window-created', (_event, window) => track(window));
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isVisible()) track(window);
      }
    });
    const samples = [];
    for (const [task, scenario] of [
      ['screenshot', 'first'], ['screenshot', 'cold'], ['screenshot', 'ready'], ['recording', 'ready'],
      ['screenshot', 'immediate'], ['recording', 'immediate'],
    ] as const) {
      if ((scenario === 'ready' || scenario === 'cold') && !process.env.WORLDLINEBOX_CAPTURE_LATENCY_BASELINE) {
        // The startup shell is not ready just because a BrowserWindow exists.
        // Wait for the exact renderer state at which it can consume an open.
        await expect.poll(() => application.evaluate(async ({ BrowserWindow }) => {
          const standby = BrowserWindow.getAllWindows().find(win => !win.isVisible() && win.webContents.getURL().endsWith('?window=screen-tools-standby'));
          return standby ? standby.webContents.executeJavaScript("performance.getEntriesByName('capture-editor-await-context').length").catch(() => 0) : 0;
        })).toBe(1);
        if (scenario === 'cold') await application.evaluate(({ BrowserWindow }) => {
          BrowserWindow.getAllWindows().find(win => !win.isVisible() && win.webContents.getURL().endsWith('?window=screen-tools-standby'))!.destroy();
        });
      }
      const cpuTimes = () => cpus().reduce((sum, item) => ({ total: sum.total + Object.values(item.times).reduce((a, b) => a + b, 0), idle: sum.idle + item.times.idle }), { idle: 0, total: 0 });
      const before = cpuTimes();
      const result = await main.evaluate(async ({ task, baseline }) => {
        const api = (globalThis as unknown as { worldlinebox: { captureTools: WorldlineBoxCaptureToolsApi } }).worldlinebox.captureTools;
        const start = performance.now(); const result = await api.request({ type: 'open', task, ...(!baseline && { includeSource: false }) });
        return { ok: result.ok, invoked: performance.timeOrigin + start, elapsed: performance.now() - start };
      }, { task, baseline: !!process.env.WORLDLINEBOX_CAPTURE_LATENCY_BASELINE });
      const after = cpuTimes();
      expect(result.ok).toBe(true);
      const tool = application.windows().find(page => page.url().includes('window=capture-tools'))!;
      await expect(tool.locator('.desktop-screenshot-overlay')).toBeVisible();
      const timing = await tool.evaluate(() => ({
        awaitingContext: performance.timeOrigin + (performance.getEntriesByName('capture-editor-await-context')[0]?.startTime ?? 0),
        reused: location.search.includes('screen-tools-standby'),
        marks: Object.fromEntries(performance.getEntriesByType('mark').filter(item => item.name.startsWith('capture-editor-')).map(item => [item.name, performance.timeOrigin + item.startTime])),
        navigation: performance.getEntriesByType('navigation').map(entry => entry.toJSON()),
        resources: performance.getEntriesByType('resource').filter(entry => entry.duration > 40 && entry.name.startsWith('file:'))
          .map(entry => ({ name: new URL(entry.name).pathname.split('/').at(-1), duration: entry.duration })),
      }));
      const readyBeforeOpenMs = Math.round(result.invoked - timing.awaitingContext);
      samples.push({ task, scenario, reused: timing.reused, readyBeforeOpenMs, invoked: result.invoked, elapsed: Math.round(result.elapsed),
        cpuPercent: Math.round((1 - (after.idle - before.idle) / (after.total - before.total)) * 100), timing });
      if (!process.env.WORLDLINEBOX_CAPTURE_LATENCY_BASELINE) {
        if (scenario === 'cold') expect(timing.reused).toBe(false);
        if (scenario === 'ready') { expect(timing.reused).toBe(true); expect(readyBeforeOpenMs).toBeGreaterThanOrEqual(0); }
      }
      await tool.evaluate(async () => { await (globalThis as unknown as { worldlinebox: { captureTools: WorldlineBoxCaptureToolsApi } }).worldlinebox.captureTools.request({ type: 'close' } satisfies CaptureToolsRequest); }).catch(() => undefined);
      await expect.poll(() => application.windows().some(page => page.url().includes('window=capture-tools'))).toBe(false);
    }
    const trace = await application.evaluate(() => Reflect.get(globalThis, '__captureLatency'));
    const frames = trace.filter((entry: { stage: string }) => entry.stage === 'first-frame');
    expect(frames).toHaveLength(samples.length);
    for (const frame of frames) expect(frame).toMatchObject({ shell: false, surface: true, decoded: true });
    const output = path.resolve('.tools/test-output/capture-startup'); mkdirSync(output, { recursive: true });
    writeFileSync(path.join(output, process.env.WORLDLINEBOX_CAPTURE_LATENCY_BASELINE ? 'before.json' : 'after.json'), JSON.stringify({ samples, trace }, null, 2));
    console.log('CAPTURE_STARTUP_MS', JSON.stringify(samples.map(({ task, scenario, reused, readyBeforeOpenMs, elapsed }) => ({ task, scenario, reused, readyBeforeOpenMs, elapsed }))));
    if (!process.env.WORLDLINEBOX_CAPTURE_LATENCY_BASELINE) {
      expect(samples[0]!.elapsed, 'First invocation').toBeLessThan(4500);
      const repeated = samples.slice(1).map(sample => sample.elapsed).sort((a, b) => a - b);
      expect(repeated[Math.floor(repeated.length / 2)], 'Repeated invocation median').toBeLessThan(2000);
      for (const sample of samples.slice(1)) expect(sample.elapsed, sample.task).toBeLessThan(4000);
    }
  } finally {
    await application.close();
    cleanup(profile);
  }
});
