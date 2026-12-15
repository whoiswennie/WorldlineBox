// @vitest-environment happy-dom
import { Activity, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import type { DshInstance, DshLauncherRequest, DshLauncherResponse, DshLauncherState, DshRuntime, DshOperation, WorldlineBoxDshLauncherApi } from '../../src/shared/dsh-launcher';
import { DshLauncher } from '../../src/renderer/launcher/DshLauncher';
import { LocaleProvider } from '../../src/renderer/i18n';
import bundledDsh from '../../resources/dsh-runtime-release.json';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(async () => {
  await act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.useRealTimers();
});

function runtime(id: string, version: string): DshRuntime {
  return { id, version, nodeVersion: '24.15.0', platform: 'win32-x64', adapter: 'node-cli-web-v1', source: 'official', sourceSha256: 'a'.repeat(64), contentSha256: 'b'.repeat(64), installedAt: '2026-10-12T00:00:00Z', fileCount: 500, byteLength: 5000 };
}

function instance(id: string, name: string): DshInstance {
  return { id, name, runtimeId: 'runtime-a', profile: 'web', status: 'stopped', homePath: `C:\\managed\\${id}\\home`, agentsPath: `C:\\managed\\${id}\\agents`, workspacePath: `C:\\managed\\${id}\\workspace`, browserPartition: `persist:dsh-${id}`, isDefault: id === 'instance-a', createdAt: '2026-10-12T00:00:00Z', updatedAt: '2026-10-12T00:00:00Z' };
}

function fixture(operations: DshOperation[] = [], extra: Partial<DshLauncherState> = {}) {
  let state: DshLauncherState = { supported: true, rootPath: 'C:\\managed', runtimes: [runtime('runtime-a', '0.9.0'), runtime('runtime-b', '0.10.0')], instances: [instance('instance-a', '环境 A'), instance('instance-b', '环境 B')], snapshots: [], packs: [], operations, ...extra };
  let listener: ((state: DshLauncherState) => void) | undefined;
  const unsubscribe = vi.fn();
  const request = vi.fn(async (input: DshLauncherRequest): Promise<DshLauncherResponse> => {
    if (input.type === 'state') return { ok: true, state };
    if (input.type === 'instance.logs') return { ok: true, text: 'instance log: <script>not executable</script>' };
    if (input.type === 'operation.clear-finished') {
      const count = state.operations.filter(operation => operation.status !== 'running').length;
      state = { ...state, operations: state.operations.filter(operation => operation.status === 'running') };
      return { ok: true, state, removedOperations: count };
    }
    if (input.type === 'instance.default') {
      state = { ...state, instances: state.instances.map(value => ({ ...value, isDefault: value.id === input.instanceId })) };
      return { ok: true, state };
    }
    if (input.type === 'cli.select') {
      state = { ...state, cli: { ...state.cli!, selectedInstanceId: input.instanceId } };
      return { ok: true, state };
    }
    if (input.type === 'terminal.input') return { ok: true };
    if (input.type === 'terminal.open') {
      state = { ...state, cli: { ...state.cli!, terminal: { id: 'private-terminal', instanceId: state.cli!.selectedInstanceId!, runtimeVersion: '0.9.0', status: 'running', cwd: 'C:\\managed\\shared\\workspace' } } };
      return { ok: true, state };
    }
    if (input.type === 'terminal.close') {
      state = { ...state, cli: { ...state.cli!, terminal: { ...state.cli!.terminal!, status: 'stopped' } } };
      return { ok: true, state };
    }
    return { ok: true, operationId: 'operation-a' };
  });
  const api: WorldlineBoxDshLauncherApi = {
    request,
    onChanged: vi.fn((next) => { listener = next; return unsubscribe; }),
  };
  return { api, request, unsubscribe, state: () => state, async publish(next: DshLauncherState) { state = next; await act(() => listener?.(next)); } };
}

async function mount(api: WorldlineBoxDshLauncherApi, onOpenModelSettings?: () => void) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(<LocaleProvider initialPreference="zh-CN"><DshLauncher api={api} onOpenModelSettings={onOpenModelSettings} /></LocaleProvider>));
}

function button(text: string, scope: ParentNode = document): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find((item) => item.getAttribute('aria-label') === text || item.textContent === text || item.querySelector('span')?.textContent === text);
  if (!found) throw new Error(`Button missing: ${text}`);
  return found;
}

async function click(text: string, scope?: ParentNode) { await act(async () => button(text, scope).click()); }

it('guides the first setup from a release to creating the selected runtime and opening model settings', async () => {
  const f = fixture([], { instances: [], runtimes: [], versions: { source: 'github-npm', stale: false, entries: [
    ...Array.from({ length: 13 }, (_, i) => ({ version: `0.2.3-alpha.${i}`, channel: 'alpha' as const, recommended: false, nodeRange: '>=24', integrity: 'fixture', releaseUrl: 'https://example.invalid/preview' })),
    { version: '0.2.2', channel: 'stable', recommended: true, nodeRange: '>=24', integrity: 'fixture', releaseUrl: 'https://example.invalid/0.2.2' },
  ] } });
  const modelSettings = vi.fn();
  await mount(f.api, modelSettings);
  expect(container!.querySelector('[aria-current="step"] h2')?.textContent).toBe('安装 DSH 运行版本');
  await click('全局模型');
  expect(modelSettings).toHaveBeenCalledOnce();
  await click('获取运行版本');
  expect(container!.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('官方版本');
  expect(container!.querySelector('[data-dsh-version]')?.getAttribute('data-dsh-version')).toBe('0.2.2');
  await click('安装版本');
  expect(f.request).toHaveBeenCalledWith({ type: 'runtime.install', version: '0.2.2' });
  await f.publish({ ...f.state(), runtimes: [runtime('runtime-a', '0.2.1'), runtime('runtime-b', '0.2.2')] });
  await click('创建实例', container!.querySelector('[data-dsh-version="0.2.2"]')!);
  await click('保存', document.querySelector('[role="dialog"]')!);
  expect(f.request).toHaveBeenCalledWith({ type: 'instance.create', name: '我的 DSH', runtimeId: 'runtime-b' });
  expect(container!.querySelector('[aria-current="step"] h2')?.textContent).toBe('创建共享实例');
  await f.publish({ ...f.state(), instances: [{ ...instance('instance-a', '我的 DSH'), runtimeId: 'runtime-b' }] });
  expect(container!.querySelector('[data-dsh-setup]')).toBeNull();
  await click('全局模型');
  expect(modelSettings).toHaveBeenCalledTimes(2);
  await click('打开目录 · 工作区');
  expect(f.request).toHaveBeenCalledWith({ type: 'instance.folder', instanceId: 'instance-a', scope: 'workspace' });
});

it('shows real progress during initial setup instead of offering a duplicate install', async () => {
  const f = fixture([{ id: 'setup', kind: 'runtime.bundle', label: 'DSH 0.2.2', status: 'running', phase: 'preparing', progress: 37, startedAt: '2026-10-12T00:00:00Z' }], { instances: [], runtimes: [] });
  await mount(f.api);
  expect(container!.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('37');
  expect(container!.textContent).not.toContain('获取运行版本');
  await click('查看操作详情');
  expect(container!.querySelector('[data-dsh-operation="setup"]')).not.toBeNull();
});

it('supports keyboard navigation through runtime sources and preselects the exact local runtime', async () => {
  const f = fixture();
  await mount(f.api);
  await click('运行版本');
  const switchTabs = async (key: string) => {
    const tab = container!.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')!;
    await act(async () => { tab.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
    expect(document.activeElement).toBe(container!.querySelector('[role="tab"][aria-selected="true"]'));
  };
  await switchTabs('End');
  expect(document.activeElement?.textContent).toBe('本地导入');
  await switchTabs('ArrowRight');
  await click('创建实例', container!.querySelector('[data-dsh-runtime="runtime-b"]')!);
  await click('保存', document.querySelector('[role="dialog"]')!);
  expect(f.request).toHaveBeenCalledWith({ type: 'instance.create', name: '我的 DSH', runtimeId: 'runtime-b' });
});

it('ignores an old startup snapshot and a failed refresh after newer launcher events', async () => {
  const f = fixture();
  const stale = f.state();
  let finish!: (value: DshLauncherResponse) => void;
  const defer = () => new Promise<DshLauncherResponse>(resolve => { finish = resolve; });
  f.request.mockImplementationOnce(defer);
  await mount(f.api);
  await f.publish({ ...stale, instances: [{ ...stale.instances[0]!, status: 'running' }] });
  await act(() => finish({ ok: true, state: stale }));
  expect(button('打开 / 返回工作台').disabled).toBe(false);

  f.request.mockImplementationOnce(defer);
  await click('刷新');
  await f.publish(stale);
  await act(() => finish({ ok: false, error: 'Obsolete refresh failure' }));
  expect(button('启动实例').disabled).toBe(false);
  expect(container!.querySelector('[role="alert"]')).toBeNull();
});

it('clears the connection error after a successful retry and ignores a slower prior refresh', async () => {
  const f = fixture();
  f.request.mockRejectedValueOnce(new Error('Connection unavailable'));
  await mount(f.api);
  expect(container!.querySelector('[role="alert"]')?.textContent).toContain('Connection unavailable');
  let finish!: (value: DshLauncherResponse) => void;
  f.request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await click('刷新');
  await click('刷新');
  await act(() => finish({ ok: true, state: { ...f.state(), instances: [] } }));
  expect(container!.querySelector('[role="alert"]')).toBeNull();
  expect(button('启动实例').disabled).toBe(false);
});

it('keeps the unavailable state after dismissing a failed load until a retry succeeds', async () => {
  const f = fixture();
  f.request.mockResolvedValueOnce({ ok: false, error: 'Temporarily unavailable' });
  await mount(f.api);
  await click('关闭', container!.querySelector('[role="alert"]')!);
  expect(container!.textContent).toContain('启动器服务不可用');
  await click('刷新');
  expect(container!.textContent).not.toContain('启动器服务不可用');
  expect(button('启动实例').disabled).toBe(false);
});

async function selectInstance(id: string) {
  const picker = container!.querySelector<HTMLSelectElement>('.launcher-instance-toolbar select')!;
  await act(() => {
    picker.value = id;
    picker.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

it('marks and protects the fallback after another instance becomes the shared executor', async () => {
  const f = fixture([], { instances: [
    { ...instance('instance-a', 'WorldlineBox DSH'), isBundled: true, isDefault: false },
    { ...instance('instance-b', '个人 DSH'), isDefault: true, runtimeId: 'runtime-b' },
  ] });
  await mount(f.api);
  expect(container!.querySelector('option[value="instance-a"]')?.textContent).toContain('WorldlineBox DSH · 内置兜底实例');
  expect(button('归档实例').disabled).toBe(false);
  await selectInstance('instance-a');
  expect(container!.querySelector('.launcher-instance-title h1')?.textContent).toBe('WorldlineBox DSH');
  expect(button('归档实例').disabled).toBe(true);
  expect(button('删除实例').disabled).toBe(true);
  expect(button('升级运行版本').disabled).toBe(true);
  expect(button('设为共享执行实例').disabled).toBe(false);
  await click('运行版本', container!.querySelector('.launcher-navigation')!);
  const bundled = container!.querySelector('[data-dsh-runtime="runtime-a"]')!;
  expect(bundled.textContent).toContain('内置兜底版本');
  expect(button('删除运行版本', bundled).disabled).toBe(true);
});

it('shows the shared default and prevents starting it again while it prewarms', async () => {
  const previous = { ...instance('instance-a', '旧终端实例'), isDefault: false };
  const fallback = { ...instance('instance-b', 'WorldlineBox DSH'), isDefault: true, isBundled: true as const };
  const f = fixture([], {
    cli: { selectedInstanceId: 'instance-a', commandPath: '', binPath: '', pathEnabled: false, output: '', terminals: [] },
    instances: [previous, fallback],
    executionReadiness: { instanceId: fallback.id, status: 'warming', updatedAt: fallback.updatedAt },
  });
  await mount(f.api);
  expect(container!.querySelector('.launcher-instance-title h1')?.textContent).toBe('WorldlineBox DSH');
  expect(button('启动中…').disabled).toBe(true);
  await f.publish({ ...f.state(), instances: [previous, { ...fallback, status: 'starting' }], executionReadiness: undefined });
  expect(button('启动中…').disabled).toBe(true);
  expect(button('启动中…').getAttribute('aria-busy')).toBe('true');
  await click('启动中…');
  expect(f.request).not.toHaveBeenCalledWith({ type: 'instance.start', instanceId: fallback.id });

  await f.publish({ ...f.state(), instances: [previous, { ...fallback, status: 'running' }] });
  expect(button('打开 / 返回工作台').disabled).toBe(false);
  await click('打开 / 返回工作台');
  expect(f.request).toHaveBeenCalledWith({ type: 'instance.open', instanceId: fallback.id });

  await f.publish({ ...f.state(), instances: [previous, { ...fallback, status: 'failed' }] });
  expect(button('启动实例').disabled).toBe(false);
  await click('启动实例');
  expect(f.request).toHaveBeenCalledWith({ type: 'instance.start', instanceId: fallback.id });
});

it('explains blocked actions for the updating fallback and allows a fresh click after completion', async () => {
  const fallback = { ...instance('instance-a', 'WorldlineBox DSH'), isBundled: true as const };
  const custom = instance('instance-b', '独立实例');
  const update: DshOperation = { id: 'bundle', kind: 'runtime.bundle', label: 'DSH ' + bundledDsh.version,
    status: 'running', phase: 'extracting', startedAt: fallback.createdAt };
  const f = fixture([update], { instances: [fallback, custom] });
  await mount(f.api);
  expect(button('启动实例').getAttribute('aria-disabled')).toBe('true');
  await click('启动实例');
  expect(document.querySelector('.launcher-notification-region')?.textContent).toContain('内置 DSH 正在更新');
  await click('重命名');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await f.publish({ ...f.state(), instances: [{ ...fallback, status: 'running' }, custom] });
  await click('打开 / 返回工作台');
  await click('停止实例');
  expect(f.request.mock.calls.map(([request]) => request.type)).toEqual(['state']);
  await selectInstance(custom.id);
  expect(button('启动实例').getAttribute('aria-disabled')).toBeNull();
  await click('启动实例');
  expect(f.request).toHaveBeenCalledWith({ type: 'instance.start', instanceId: custom.id });
  await f.publish({ ...f.state(), operations: [{ ...update, status: 'succeeded' }], instances: [fallback, custom] });
  await selectInstance(fallback.id);
  expect(f.request).not.toHaveBeenCalledWith({ type: 'instance.start', instanceId: fallback.id });
  await click('启动实例');
  expect(f.request).toHaveBeenCalledWith({ type: 'instance.start', instanceId: fallback.id });
});

it('shows the same release sync and its result after switching away from the catalogue', async () => {
  const subject = fixture([], { versions: { source: 'cache', stale: true, entries: [] } });
  await mount(subject.api);
  const navigation = container!.querySelector('.launcher-navigation')!;
  await click('运行版本', navigation);
  await click('官方版本');
  expect(subject.request).toHaveBeenCalledWith({ type: 'versions.refresh', ifStale: true });
  const sync: DshOperation = {
    id: 'catalogue', kind: 'versions.refresh', label: '同步官方 DSH 发行版',
    status: 'running', phase: 'catalogue-fetching', progress: 0, startedAt: '2026-11-12T02:00:00Z',
  };
  await subject.publish({ ...subject.state(), operations: [sync] });
  expect(button('正在同步').disabled).toBe(true);
  expect(container!.querySelector('[data-dsh-catalogue-sync]')?.textContent).toContain('正在读取 GitHub');
  await click('操作记录', navigation);
  expect(container!.querySelectorAll('[data-dsh-operation="catalogue"]')).toHaveLength(1);
  await subject.publish({ ...subject.state(), operations: [{ ...sync, phase: 'catalogue-waiting-npm', progress: 50 }] });
  await click('运行版本', navigation);
  expect(container!.querySelector('[data-dsh-catalogue-sync]')?.textContent).toContain('正在等待 npm');
  const fetchedAt = '2026-11-12T02:00:03Z';
  await subject.publish({ ...subject.state(), operations: [{ ...sync, status: 'succeeded', phase: 'completed', finishedAt: fetchedAt }],
    versions: { source: 'github-npm', stale: false, fetchedAt, entries: [{ version: '0.2.2', channel: 'stable', recommended: true, nodeRange: '>=24', integrity: 'fixture', releaseUrl: 'https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2' }] } });
  expect(container!.querySelector('[data-dsh-catalogue-sync]')).toBeNull();
  expect(container!.querySelector('time[datetime="' + fetchedAt + '"]')?.textContent).toContain('上次同步');
  expect(container!.querySelector('[data-dsh-version="0.2.2"]')).not.toBeNull();
  expect(button('刷新版本').disabled).toBe(false);
});

it('browses instance details without changing shared execution or CLI selection', async () => {
  const subject = fixture([], { cli: { selectedInstanceId: 'instance-a', commandPath: '', binPath: '', pathEnabled: false, output: '', terminals: [] } });
  await mount(subject.api);
  await selectInstance('instance-a');
  await selectInstance('instance-b');
  expect(container!.querySelector('.launcher-instance-details h1')!.textContent).toBe('环境 B');
  expect(button('启动实例').disabled).toBe(false);
  expect(subject.request.mock.calls.some(([request]) => request.type === 'cli.select' || request.type === 'instance.default')).toBe(false);
  await click('运行版本', container!.querySelector('.launcher-navigation')!);
  expect(container!.querySelector('[data-dsh-official-versions]')).toBeNull();
  expect(subject.state().cli?.selectedInstanceId).toBe('instance-a');
  expect(subject.state().instances.find(value => value.isDefault)?.id).toBe('instance-a');
});

async function fill(value: string, selector = '[role="dialog"] input') {
  const field = document.querySelector<HTMLInputElement>(selector)!;
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('requires a downloadable HTTPS manifest and submits the confirmed digest with the import', async () => {
  const f = fixture();
  await mount(f.api);
  await click('整合包', container!.querySelector('.launcher-navigation')!);
  const input = '[data-pack-url-import] input';
  await fill('http://example.invalid/manifest.json', input);
  expect(button('检查链接').disabled).toBe(true);
  const manifestUrl = 'https://example.invalid/manifest.json';
  await fill(manifestUrl, input);
  const review = (url?: string): DshLauncherResponse => ({
    ok: true, reviewedManifestSha256: 'd'.repeat(64), packDistribution: {
      format: 'worldlinebox-dshpack-distribution-v2', name: 'Test', version: '1.0', createdAt: '2026-12-01',
      runtime: { ...runtime('test', '0.9.0'), npmVersion: '11.1.0', npmIntegrity: 'sha512-test',
        dependencyLockSha256: 'b'.repeat(64), payloadSha256: 'c'.repeat(64), nodeExecutableSha256: 'd'.repeat(64) },
      archive: { fileName: 'test.dshpack', byteLength: 100, sha256: 'a'.repeat(64), url },
      lock: { fileCount: 0, files: [], byteLength: 0, contentSha256: 'b'.repeat(64) },
    },
  });
  f.request.mockResolvedValueOnce(review());
  await click('检查链接');
  expect(button('下载并导入').disabled).toBe(true);
  expect(container!.querySelector('[data-pack-url-review]')?.textContent).toContain('清单缺少整合包下载地址');
  await click('关闭', document.querySelector('[role="dialog"]')!);
  f.request.mockResolvedValueOnce(review('https://example.invalid/test.dshpack'));
  await click('检查链接');
  await click('下载并导入');
  expect(f.request).toHaveBeenCalledWith({ type: 'pack.import-url', manifestUrl, reviewedManifestSha256: 'd'.repeat(64) });
  expect(document.querySelector('[data-pack-url-review]')).toBeNull();
});

it('switches between same-runtime instances and uses independent instance identities', async () => {
  const f = fixture();
  await mount(f.api);
  expect(container!.textContent).toContain('C:\\managed\\instance-a\\home');
  await selectInstance('instance-b');
  expect(container!.textContent).toContain('C:\\managed\\instance-b\\home');
  expect(container!.textContent).not.toContain('C:\\managed\\instance-a\\home');
  await click('启动实例');
  expect(f.request).toHaveBeenCalledWith({ type: 'instance.start', instanceId: 'instance-b' });
  await f.publish({ ...f.state(), instances: f.state().instances.map((item) => item.id === 'instance-b' ? { ...item, status: 'running', pid: 120, port: 4321 } : item) });
  expect(button('复制实例').disabled).toBe(true);
  expect(button('停止实例').disabled).toBe(false);
  await click('打开 / 返回工作台');
  expect(f.request).toHaveBeenCalledWith({ type: 'instance.open', instanceId: 'instance-b' });
});

const cliFixture = (running = false): NonNullable<DshLauncherState['cli']> => ({
  commandPath: 'C:\\managed\\bin\\dsh.cmd', binPath: 'C:\\managed\\bin', pathEnabled: false,
  selectedInstanceId: 'instance-a', output: 'Ready for commands',
  ...(running ? { terminal: { id: 'private-terminal', instanceId: 'instance-a', runtimeVersion: '0.9.0', status: 'running' as const, cwd: 'C:\\managed\\shared\\workspace' } } : {}),
});

it('removes the interactive terminal navigation while retaining instance CLI selection', async () => {
  await mount(fixture([], { cli: cliFixture() }).api);
  expect([...container!.querySelectorAll('.launcher-navigation button')].some(item => item.textContent === '实时终端')).toBe(false);
  expect(container!.querySelector('[data-dsh-terminal-container]')).toBeNull();
});

it('creates a named instance with an explicit pinned runtime', async () => {
  const f = fixture();
  await mount(f.api);
  await click('创建实例');
  expect(document.querySelectorAll('[role="dialog"] [role="combobox"]')).toHaveLength(1);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('用户与所有伙伴共同使用');
  await fill('新的共享实例');
  await click('保存', document.querySelector('[role="dialog"]')!);
  expect(f.request).toHaveBeenCalledWith({ type: 'instance.create', name: '新的共享实例', runtimeId: 'runtime-a' });
  expect(f.state().instances).toHaveLength(2);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it('has no save-mode switch for either verified or unchecked versions', async () => {
  const verified = runtime('runtime-a', '0.2.0-rc.2');
  const f = fixture([], { runtimes: [verified, runtime('runtime-b', '0.2.0-rc.1')] });
  await mount(f.api); await click('创建实例');
  expect(document.querySelectorAll('[role="dialog"] [role="combobox"]')).toHaveLength(1);
  await click('保存', document.querySelector('[role="dialog"]')!);
  expect(f.request).toHaveBeenCalledWith(expect.objectContaining({ type: 'instance.create', runtimeId: 'runtime-a' }));
  await click('创建实例');
  const runtimeField = document.querySelector<HTMLButtonElement>('[role="dialog"] [role="combobox"]')!;
  await act(() => runtimeField.click());
  await act(() => document.querySelector<HTMLButtonElement>('[role="option"][data-value="runtime-b"]')!.click());
  expect(document.querySelectorAll('[role="dialog"] [role="combobox"]')).toHaveLength(1);
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('独立存档');
});

it('selects the default instance and starts a second Web Host without switching away from the first', async () => {
  const a = { ...instance('instance-a', '环境 A'), status: 'running' as const };
  const f = fixture([], { instances: [a, instance('instance-b', '环境 B')], cli: cliFixture() });
  await mount(f.api);
  await selectInstance('instance-b');
  expect(f.request.mock.calls.some(([request]) => request.type === 'cli.select')).toBe(false);
  await click('设为共享执行实例');
  expect(f.request).toHaveBeenCalledWith({ type: 'instance.default', instanceId: 'instance-b' });
  expect(f.state().cli?.selectedInstanceId).toBe('instance-a');
  expect(f.request.mock.calls.some(([request]) => request.type === 'instance.stop' || request.type === 'instance.start')).toBe(false);
  expect(button('启动实例').disabled).toBe(false);
  await click('启动实例');
  expect(f.request).toHaveBeenCalledWith({ type: 'instance.start', instanceId: 'instance-b' });
});

it.each([false, true])('upgrades an instance in place regardless of its legacy owner (legacy=%s)', async legacy => {
  const target = { ...instance('instance-a', '共享环境'), ...(legacy ? { companionId: 'builtin-dafeiyu', companionName: '大肥鱼' } : {}) };
  const f = fixture([], { instances: [target] });
  await mount(f.api); await click('升级运行版本');
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain('保留原有登录、API、插件、技能和会话');
  expect(dialog.textContent).toContain('失败时恢复原版本');
  expect(dialog.querySelector('input')).toBeNull();
  expect(button('保存', dialog).disabled).toBe(true);
  await act(() => dialog.querySelector<HTMLButtonElement>('[role="combobox"]')!.click());
  await act(() => document.querySelector<HTMLButtonElement>('[role="option"][data-value="runtime-b"]')!.click());
  await click('保存', dialog);
  expect(f.request).toHaveBeenCalledWith({ type: 'instance.upgrade', instanceId: 'instance-a', runtimeId: 'runtime-b' });
  expect(f.request.mock.calls.some(([input]) => input.type === 'instance.clone' || input.type === 'companion.environment.upgrade')).toBe(false);
});

it('opens the official upgrade from the current instance and submits its identity with the release', async () => {
  const f = fixture([], { runtimes: [runtime('runtime-a', '0.2.1')], versions: { source: 'github-npm', stale: false, entries: [
    { version: '0.2.2', channel: 'stable', recommended: true, nodeRange: '>=24', integrity: 'fixture', releaseUrl: 'https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2' },
  ] } });
  await mount(f.api); await click('升级运行版本');
  await click('升级现有实例', container!.querySelector('[data-dsh-version="0.2.2"]')!);
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain('环境 A · DSH 0.2.1 → 0.2.2');
  await click('确认升级', dialog);
  expect(f.request).toHaveBeenCalledWith({ type: 'instance.upgrade-official', instanceId: 'instance-a', expectedRuntimeId: 'runtime-a', version: '0.2.2' });
  expect(f.request.mock.calls.some(([input]) => input.type === 'instance.create' || input.type === 'instance.delete')).toBe(false);
});

it('protects the selected shared instance and requires a click to repair its stopped plugin profile', async () => {
  const f = fixture([], { instances: [{ ...instance('instance-a', '共享环境'), defaultSelectedByUser: true }] });
  await mount(f.api);
  expect(button('归档实例').disabled).toBe(true);
  expect(button('删除实例').disabled).toBe(true);
  await click('修复插件环境');
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain('web-recovery-');
  expect(button('修复插件环境', dialog).hasAttribute('data-dialog-default-action')).toBe(false);
  await click('修复插件环境', dialog);
  expect(f.request).toHaveBeenCalledWith({ type: 'instance.repair-plugins', instanceId: 'instance-a' });
});

it('confirms direct deletion separately from reversible archiving and archive cleanup', async () => {
  const f = fixture([], { instances: [instance('instance-a', '旧环境')] });
  await mount(f.api);
  await click('删除实例');
  const deletion = document.querySelector('[role="dialog"]')!;
  expect(deletion.textContent).toContain('永久删除实例“旧环境”');
  expect(button('永久删除实例', deletion).hasAttribute('data-dialog-default-action')).toBe(false);
  await click('取消', deletion);
  expect(f.request.mock.calls.some(([input]) => input.type === 'instance.purge')).toBe(false);
  await click('删除实例');
  await click('永久删除实例', document.querySelector('[role="dialog"]')!);
  expect(f.request).toHaveBeenCalledWith({ type: 'instance.purge', instanceId: 'instance-a' });
  await click('归档实例');
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain('仍保存在本机');
  expect(button('导出完整备份', dialog)).toBeDefined();
  await click('归档实例', dialog);
  expect(f.request).toHaveBeenCalledWith({ type: 'instance.archive', instanceId: 'instance-a' });
  await f.publish({ ...f.state(), instances: [], archivedInstances: [{ ...instance('instance-a', '旧环境'), archivedAt: '2026-11-12T08:00:00Z', runtimeVersion: '0.9.0' }] });
  await click('已归档实例');
  await click('恢复实例');
  expect(f.request).toHaveBeenCalledWith({ type: 'instance.unarchive', instanceId: 'instance-a' });
  await click('永久删除实例');
  const purge = document.querySelector('[role="dialog"]')!;
  expect(button('永久删除实例', purge).hasAttribute('data-dialog-default-action')).toBe(false);
  expect(f.request.mock.calls.some(([input]) => input.type === 'instance.purge-archive')).toBe(false);
  await click('永久删除实例', purge);
  expect(f.request).toHaveBeenCalledWith({ type: 'instance.purge-archive', instanceId: 'instance-a' });
});

it('lets the user remove a retained snapshot that still references an old version', async () => {
  const snapshot = { id: 'snapshot-a', instanceId: 'deleted', name: '旧实例快照', runtimeId: 'runtime-a',
    createdAt: '2026-11-12T08:00:00Z', contentSha256: 'a'.repeat(64), fileCount: 1, byteLength: 12 };
  const f = fixture([], { instances: [], snapshots: [snapshot] });
  await mount(f.api);
  await click('运行版本', container!.querySelector('.launcher-navigation')!);
  const runtimeCard = () => container!.querySelector('[data-dsh-runtime="runtime-a"]')!;
  expect(button('删除运行版本', runtimeCard()).disabled).toBe(true);
  await click('删除快照 · 旧实例快照');
  await click('确认', document.querySelector('[role="dialog"]')!);
  expect(f.request).toHaveBeenCalledWith({ type: 'snapshot.delete', snapshotId: snapshot.id });
  await f.publish({ ...f.state(), snapshots: [] });
  expect(button('删除运行版本', runtimeCard()).disabled).toBe(false);
});

it('requires a concrete credentials notice before exporting a full backup', async () => {
  const f = fixture();
  await mount(f.api);
  await click('快照与备份');
  await click('导出完整备份');
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain('没有自动脱敏');
  expect(f.request.mock.calls.some(([input]) => input.type === 'backup.export')).toBe(false);
  await click('我了解，选择导出位置');
  expect(f.request).toHaveBeenCalledWith({ type: 'backup.export', instanceId: 'instance-a' });
});

it('creates a pack with a fixed version and installs packs into a named new instance', async () => {
  const f = fixture();
  await mount(f.api);
  await click('快照与备份');
  await click('生成整合包');
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain('凭据');
  await fill('角色工具环境');
  await click('保存', document.querySelector('[role="dialog"]')!);
  expect(f.request).toHaveBeenCalledWith({ type: 'pack.create', instanceId: 'instance-a', name: '角色工具环境', version: '1.0.0' });
  await f.publish({ ...f.state(), packs: [{ id: 'pack-a', name: '角色工具环境', version: '1.0.0', runtimeId: 'runtime-a', runtimeVersion: '0.9.0', contentSha256: 'b'.repeat(64), createdAt: '2026-10-12T00:00:00Z', fileCount: 500, byteLength: 5000 }] });
  await click('整合包', container!.querySelector('.launcher-navigation')!);
  await click('安装为新实例');
  await fill('独立的整合包实例');
  await click('保存', document.querySelector('[role="dialog"]')!);
  expect(f.request).toHaveBeenCalledWith({ type: 'pack.install', packId: 'pack-a', name: '独立的整合包实例' });
});

it('shows asynchronous failures and suspends subscriptions and log polling when hidden', async () => {
  const f = fixture();
  await mount(f.api);
  await f.publish({ ...f.state(), operations: [{ id: 'operation-a', kind: 'instance.start', label: '启动 环境 A', instanceId: 'instance-a', status: 'failed', phase: 'failed', error: 'Port unavailable', startedAt: '2026-10-12T00:00:00Z' }] });
  expect(container!.querySelector('[role="alert"]')!.textContent).toContain('Port unavailable');
  await click('操作记录');
  expect(container!.textContent).toContain('Port unavailable');
  await click('实例', container!.querySelector('.launcher-navigation')!);
  await click('运行日志');
  expect(container!.querySelector('[data-dsh-logs]')!.textContent).toContain('<script>not executable</script>');
  expect(container!.querySelector('[data-dsh-logs] script')).toBeNull();
  await act(() => root!.render(<LocaleProvider initialPreference="zh-CN"><Activity mode="hidden"><DshLauncher api={f.api} /></Activity></LocaleProvider>));
  expect(f.unsubscribe).toHaveBeenCalled();
});

it('keeps startup failures in history and does not re-alert dismissed or retried failures', async () => {
  const old: DshOperation = { id: 'old-download', kind: 'runtime.download', label: '旧下载', status: 'failed', phase: 'failed', error: 'Invalid URL', startedAt: '2026-10-12T00:00:00Z' };
  const f = fixture([old]);
  await mount(f.api);
  expect(container!.querySelector('[role="alert"]')).toBeNull();
  await click('操作记录');
  expect(container!.querySelector('[data-dsh-operation="old-download"]')!.textContent).toContain('Invalid URL');
  const failure = { ...old, id: 'new-download', error: 'Current network error' };
  await f.publish({ ...f.state(), operations: [failure, old] });
  await click('关闭', container!.querySelector('[role="alert"]')!);
  await click('刷新');
  expect(container!.querySelector('[role="alert"]')).toBeNull();
  const retryFailure = { ...failure, kind: 'runtime.verify', id: 'retry-verify', error: 'Current import error' };
  await f.publish({ ...f.state(), operations: [retryFailure, failure, old] });
  expect(container!.querySelector('[role="alert"]')!.textContent).toContain('Current import error');
  await click('运行版本', container!.querySelector('.launcher-navigation')!);
  await click('校验运行文件', container!.querySelector('[data-dsh-runtime="runtime-a"]')!);
  expect(container!.querySelector('[role="alert"]')).toBeNull();
  await click('刷新');
  expect(container!.querySelector('[role="alert"]')).toBeNull();
});

it('clears finished history through the typed API while retaining ongoing operations', async () => {
  const failed: DshOperation = { id: 'failed-download', kind: 'runtime.download', label: '旧下载', status: 'failed', phase: 'failed', error: 'Invalid URL', startedAt: '2026-10-12T00:00:00Z' };
  const active = { ...failed, id: 'active-download', label: '当前下载', status: 'running' as const, phase: 'downloading', error: undefined };
  const f = fixture([active, failed]); await mount(f.api); await click('操作记录');
  expect(button('清理已结束记录').disabled).toBe(false);
  await click('清理已结束记录');
  expect(f.request).toHaveBeenCalledWith({ type: 'operation.clear-finished' });
  expect(container!.querySelector('[data-dsh-operation="failed-download"]')).toBeNull();
  expect(container!.querySelector('[data-dsh-operation="active-download"]')).not.toBeNull();
  expect(button('清理已结束记录').disabled).toBe(true);
  expect(container!.querySelector('[role="status"]')!.textContent).toContain('已清理 1 条');
  expect(container!.querySelector('.launcher-main [role="status"]')).toBeNull();
  expect(container!.querySelector('[role="status"]')!.closest('[data-dsh-notification]')).not.toBeNull();
});

it('expires success feedback while preserving the workspace nodes and scroll position', async () => {
  vi.useFakeTimers();
  const finished: DshOperation = { id: 'finished', kind: 'runtime.verify', label: '已完成校验', status: 'succeeded', phase: 'completed', startedAt: '2026-10-12T00:00:00Z' };
  const f = fixture([finished]); await mount(f.api); await click('操作记录');
  const main = container!.querySelector<HTMLElement>('.launcher-main')!;
  const heading = main.querySelector('.launcher-page-heading');
  main.scrollTop = 80;
  await click('清理已结束记录');
  expect(main.querySelector('.launcher-page-heading')).toBe(heading);
  expect(main.scrollTop).toBe(80);
  expect(main.querySelector('[role="status"]')).toBeNull();
  expect(container!.querySelector('[data-dsh-notification]')).not.toBeNull();
  await act(async () => vi.advanceTimersByTime(5_001));
  expect(container!.querySelector('[data-dsh-notification]')).toBeNull();
  expect(main.querySelector('.launcher-page-heading')).toBe(heading);
  expect(main.scrollTop).toBe(80);
});

it('keeps errors floating with readable details and explicitly routes to operation history', async () => {
  const f = fixture(); await mount(f.api);
  const main = container!.querySelector<HTMLElement>('.launcher-main')!;
  const card = main.querySelector('.launcher-card');
  main.scrollTop = 150;
  await f.publish({ ...f.state(), operations: [{ id: 'new-failure', kind: 'runtime.verify', label: '校验失败', status: 'failed', phase: 'failed', error: 'A long failure message with diagnostic detail', startedAt: '2026-10-12T00:00:00Z' }] });
  expect(main.querySelector('[role="alert"]')).toBeNull();
  expect(main.querySelector('.launcher-card')).toBe(card);
  expect(main.scrollTop).toBe(150);
  await click('详细信息', container!.querySelector('[data-dsh-notification]')!);
  expect(container!.querySelector('.launcher-notice-details')!.textContent).toContain('diagnostic detail');
  expect(main.querySelector('.launcher-card')).toBe(card);
  expect(main.scrollTop).toBe(150);
  await click('查看操作详情', container!.querySelector('[data-dsh-notification]')!);
  expect(container!.querySelector('[data-dsh-operation="new-failure"]')).not.toBeNull();
  expect(container!.querySelector('[data-dsh-notification]')).toBeNull();
});
