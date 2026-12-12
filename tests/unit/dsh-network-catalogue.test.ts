import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { app, type Session } from 'electron';
import { removeManaged } from '../../src/main/dsh/files';
import type { DshLauncherRequest, DshLauncherResponse } from '../../src/shared/dsh-launcher';

const transport = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ app: { getPath: vi.fn(), getAppPath: () => process.cwd(), isPackaged: false }, session: { fromPartition: vi.fn() } }));
vi.mock('../../src/main/dsh/electron-https-download', () => ({
  createElectronHttpsDownload: () => (url: string, input: unknown) => transport(url, input),
  createElectronPublicationRequest: () => (url: string, input: unknown) => transport(url, input),
}));
import { DEFAULT_LAUNCHER_NETWORK, LauncherNetwork, validateLauncherNetwork } from '../../src/main/dsh/launcher-network';
import { DSH_NPM_METADATA, OfficialVersionCatalogue, parseOfficialNpmVersions } from '../../src/main/dsh/official-versions';
import { DshLauncher } from '../../src/main/dsh/launcher';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await removeManaged(tmpdir(), root); });
beforeEach(() => { transport.mockReset(); });
async function temporary() { const root = await mkdtemp(path.join(tmpdir(), 'worldlinebox-dsh-network-')); roots.push(root); return root; }
function scope() { return { setProxy: vi.fn(async () => undefined), forceReloadProxyConfig: vi.fn(async () => undefined), closeAllConnections: vi.fn(async () => undefined), resolveProxy: vi.fn(async () => 'PROXY 127.0.0.1:7897') }; }
const sri = `sha512-${Buffer.alloc(64, 4).toString('base64')}`;
it('rejects a stale profile replacement after a concurrent policy change without undoing that change', async () => {
  const network = new LauncherNetwork(await temporary(), () => undefined, () => scope() as unknown as Session);
  await network.init();
  const before = network.state();
  const applied = network.patch({ pythonIndex: 'https://pypi.example/simple' }, before.revision);
  const stale = network.patch({ proxyProfiles: [] }, before.revision);
  await applied;
  await expect(stale).rejects.toThrow('重新读取');
  expect(network.state().settings.proxyProfiles).toEqual(before.settings.proxyProfiles);
  expect(await network.packageSources()).toMatchObject({ revision: before.revision + 1, pythonIndex: 'https://pypi.example/simple' });
});
function release(version: string) { return { name: '@deepseek-ai/dsh', version, engines: { node: '^22.19.0 || >=24.0.0' }, dist: { integrity: sri, tarball: `https://registry.npmjs.org/@deepseek-ai/dsh/-/dsh-${version}.tgz` } }; }
const npm = { name: '@deepseek-ai/dsh', 'dist-tags': { latest: '0.2.0-rc.2' }, versions: Object.fromEntries(['0.2.0-rc.2', '0.2.1-alpha.2', '0.2.1-alpha.10'].map(version => [version, release(version)])) };

describe('hot launcher networking', () => {
  it('releases the shared network subscription when closed during startup', async () => {
    const root = await temporary();
    vi.mocked(app.getPath).mockReturnValue(root);
    const network = new LauncherNetwork(root, () => undefined, () => scope() as unknown as Session);
    await network.init();
    const unsubscribe = vi.fn();
    vi.spyOn(network, 'subscribe').mockReturnValue(unsubscribe);
    const launcher = new DshLauncher(() => undefined, undefined, network);
    await launcher.shutdown();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(transport).not.toHaveBeenCalled();
  });
  it('persists smart/global policy, shares exact CDN routes with all sessions and Node, and rolls back failures', async () => {
    const root = await temporary(); const first = scope(); const second = scope();
    const select = vi.fn(async () => ['s.pximg.net']);
    const service = new LauncherNetwork(root, () => undefined, () => first as unknown as Session, select);
    await service.init(); expect(select).not.toHaveBeenCalled();
    await service.patch({ proxyMode: 'custom', proxyRouting: 'smart' });
    expect(select).toHaveBeenCalledOnce();
    await service.attachSession(second as unknown as Session);
    for (const current of [first, second]) expect(current.setProxy).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'fixed_servers', proxyBypassRules: expect.stringContaining(';s.pximg.net') }));
    expect(await service.resolveProxy('https://s.pximg.net/style.css')).toBe('DIRECT');
    expect(await service.resolveProxy('https://www.bilibili.com')).toBe('DIRECT');
    expect(await service.resolveProxy('https://accounts.pixiv.net/login')).toBe(service.state().settings.proxyUrl);
    expect(await service.resolveProxy('https://i.pximg.net/image.jpg')).toBe(service.state().settings.proxyUrl);
    expect(service.state().smartDirectHosts).toEqual(['s.pximg.net']);
    first.setProxy.mockRejectedValueOnce(Error('cannot apply smart policy'));
    await expect(service.patch({ proxyRouting: 'global' })).rejects.toThrow('cannot apply smart policy');
    expect(service.state().settings.proxyRouting).toBe('smart');
    expect(await service.resolveProxy('https://s.pximg.net/style.css')).toBe('DIRECT');
    await service.setProxyEnabled(false); await service.setProxyEnabled(true);
    expect(service.state().settings.proxyRouting).toBe('smart');
    const reopened = new LauncherNetwork(root, () => undefined, () => scope() as unknown as Session, select); await reopened.init();
    expect(await reopened.resolveProxy('https://s.pximg.net/style.css')).toBe('DIRECT');
    await reopened.patch({ proxyRouting: 'global' });
    expect(reopened.state().smartDirectHosts).toEqual([]);
    expect(await reopened.resolveProxy('https://s.pximg.net/style.css')).toBe(service.state().settings.proxyUrl);
    expect(await reopened.resolveProxy('https://www.bilibili.com/')).toBe(service.state().settings.proxyUrl);
    expect(await reopened.resolveProxy('http://127.0.0.1/')).toBe('DIRECT');
    expect(JSON.parse(await readFile(path.join(root, 'network.json'), 'utf8')).proxyRouting).toBe('global');
  });
  it('preserves an old SOCKS file while keeping startup usable and rejects unsupported active global routes', async () => {
    const root = await temporary();
    const saved = JSON.stringify({ ...DEFAULT_LAUNCHER_NETWORK, proxyMode: 'custom', proxyUrl: 'socks5://127.0.0.1:7891' });
    await writeFile(path.join(root, 'network.json'), saved);
    const service = new LauncherNetwork(root, () => undefined, () => scope() as unknown as Session); await service.init();
    expect(service.state().settings.proxyMode).toBe('direct');
    expect(service.state().error).toContain('SOCKS');
    expect(await readFile(path.join(root, 'network.json'), 'utf8')).toBe(saved);
    await expect(service.patch({ proxyMode: 'custom', proxyUrl: 'socks5://127.0.0.1:7891' })).rejects.toThrow('HTTP/HTTPS');
    expect(service.state().settings.proxyMode).toBe('direct');
  });
  it('keeps private child relays out of the environment applied to the application itself', async () => {
    const service = new LauncherNetwork(await temporary(), () => undefined, () => scope() as unknown as Session); await service.init();
    service.setChildEnvironmentHandler(async env => ({ ...env, HTTP_PROXY: 'http://worldlinebox:private@127.0.0.1:9000' }));
    const apply = vi.fn(); await service.setEnvironmentHandler(apply);
    expect(apply.mock.calls[0]![0].HTTP_PROXY).toBe('http://127.0.0.1:7897');
    expect((await service.environment()).HTTP_PROXY).toContain('private@');
    await service.setProxyEnabled(false);
    expect(apply.mock.lastCall![0].HTTP_PROXY).toBeUndefined();
  });
  it('disables to direct even when the OS has a proxy, and restores the same custom address after restart', async () => {
    const root = await temporary(); const current = scope();
    const service = new LauncherNetwork(root, () => undefined, () => current as unknown as Session); await service.init();
    await service.patch({ proxyMode: 'custom', proxyUrl: 'http://127.0.0.1:7896' });
    await service.setProxyEnabled(false);
    expect(current.setProxy).toHaveBeenLastCalledWith({ mode: 'direct' });
    expect(service.state().settings).toMatchObject({ proxyMode: 'direct', proxyUrl: 'http://127.0.0.1:7896', proxyResumeMode: 'custom' });
    const environment = await service.environment({ HTTP_PROXY: 'http://stale.example:9', https_proxy: 'http://stale.example:9', ALL_PROXY: 'http://stale.example:9' });
    expect(environment.HTTP_PROXY).toBeUndefined(); expect(environment.https_proxy).toBeUndefined(); expect(environment.ALL_PROXY).toBeUndefined();
    const reopened = new LauncherNetwork(root, () => undefined, () => scope() as unknown as Session); await reopened.init();
    await reopened.setProxyEnabled(true);
    expect(reopened.state().settings).toMatchObject({ proxyMode: 'custom', proxyUrl: 'http://127.0.0.1:7896' });
    expect((await reopened.environment()).HTTPS_PROXY).toBe('http://127.0.0.1:7896');
  });
  it('merges immediate policy changes inside its queue and rolls back a failed switch without losing the previous route', async () => {
    const current = scope(); const service = new LauncherNetwork(await temporary(), () => undefined, () => current as unknown as Session); await service.init();
    await Promise.all([service.patch({ npmRegistry: 'https://mirrors.huaweicloud.com/npm', npmDownloadRoute: 'registry' }), service.patch({ proxyMode: 'custom', proxyUrl: 'http://127.0.0.1:7896' })]);
    expect(service.state().settings).toMatchObject({ npmRegistry: 'https://mirrors.huaweicloud.com/npm', npmDownloadRoute: 'registry', proxyUrl: 'http://127.0.0.1:7896' });
    current.setProxy.mockRejectedValueOnce(Error('cannot change route'));
    await expect(service.setProxyEnabled(false)).rejects.toThrow('cannot change route');
    expect(service.state().settings).toMatchObject({ proxyMode: 'custom', proxyUrl: 'http://127.0.0.1:7896' });
    expect(current.closeAllConnections).toHaveBeenCalled();
    await service.patch({ proxyMode: 'system' }); await service.setProxyEnabled(false); await service.setProxyEnabled(true);
    expect(service.state().settings.proxyMode).toBe('system');
  });
  it('adds newly offered proxy ports to an old configuration once and keeps user names and later removals', async () => {
    const root = await temporary();
    const settings = { ...DEFAULT_LAUNCHER_NETWORK, proxyPresetsVersion: undefined, proxyProfiles: [
      { id: 'personal', name: 'My personal proxy', url: 'http://127.0.0.1:7896' },
      { id: 'clash-7897', name: 'Existing custom name', url: 'http://127.0.0.1:7897' },
    ] };
    await writeFile(path.join(root, 'network.json'), JSON.stringify(settings));
    const service = new LauncherNetwork(root, () => undefined, () => scope() as unknown as Session); await service.init();
    const migrated = service.state().settings;
    expect(migrated.proxyProfiles.find(profile => profile.id === 'personal')?.name).toBe('My personal proxy');
    expect(migrated.proxyProfiles.find(profile => profile.id === 'clash-7897')?.name).toBe('Existing custom name');
    expect(migrated.proxyProfiles.filter(profile => profile.url === 'http://127.0.0.1:7896')).toHaveLength(1);
    expect(migrated.proxyProfiles.some(profile => profile.url === 'http://127.0.0.1:7898')).toBe(true);
    await service.save({ ...migrated, proxyProfiles: migrated.proxyProfiles.filter(profile => profile.url !== 'http://127.0.0.1:7898') });
    const reopened = new LauncherNetwork(root, () => undefined, () => scope() as unknown as Session); await reopened.init();
    expect(reopened.state().settings.proxyProfiles.some(profile => profile.url === 'http://127.0.0.1:7898')).toBe(false);
  });
  it('updates existing and newly attached sessions and rolls every consumer back if application fails', async () => {
    const first = scope(); const second = scope(); const third = scope();
    const root = await temporary();
    const service = new LauncherNetwork(root, () => undefined, () => first as unknown as Session);
    await service.init(); await service.attachSession(second as unknown as Session);
    const environment = vi.fn<(env: NodeJS.ProcessEnv) => Promise<void>>(async () => undefined);
    await service.setEnvironmentHandler(environment);
    const direct = { ...DEFAULT_LAUNCHER_NETWORK, proxyMode: 'direct' as const };
    await Promise.all([service.save(direct), service.attachSession(third as unknown as Session)]);
    for (const session of [first, second, third]) expect(session.setProxy).toHaveBeenLastCalledWith({ mode: 'direct' });
    expect(environment).toHaveBeenLastCalledWith(expect.not.objectContaining({ HTTP_PROXY: expect.any(String) }));
    second.setProxy.mockRejectedValueOnce(Error('cannot apply proxy'));
    await expect(service.save({ ...direct, proxyMode: 'custom' })).rejects.toThrow('cannot apply proxy');
    expect(service.state().settings.proxyMode).toBe('direct');
    for (const session of [first, second, third]) expect(session.setProxy).toHaveBeenLastCalledWith({ mode: 'direct' });
    expect(JSON.parse(await readFile(path.join(root, 'network.json'), 'utf8')).proxyMode).toBe('direct');
  });
  it('shares a metadata probe, keeps other installs alive on cancellation, and resolves PAC for the selected destination', async () => {
    const proxySession=scope();
    proxySession.resolveProxy.mockImplementation(async (url?:string)=>url?.includes('npmmirror')?'DIRECT':'PROXY 127.0.0.1:7897');
    const service=new LauncherNetwork(await temporary(),()=>undefined,()=>proxySession as unknown as Session);await service.init();
    let finish!:()=>void;
    transport.mockImplementation(async (url:string,input:{signal:AbortSignal})=>{
      if(url.includes('npmmirror'))return new Promise<Response>(resolve=>{finish=()=>resolve(new Response('{"name":"zod","versions":{"4.0.0":{}}}'));});
      return new Promise<Response>((_resolve,reject)=>input.signal.addEventListener('abort',()=>reject(input.signal.reason),{once:true}));
    });
    const controller=new AbortController();const first=service.nodeInstallNetwork(controller.signal);const second=service.nodeInstallNetwork();
    await vi.waitFor(()=>expect(transport).toHaveBeenCalledTimes(2));
    controller.abort(Error('one install cancelled'));await expect(first).rejects.toThrow('one install cancelled');finish();
    const selected=await second;
    expect(selected.registry).toBe('https://registry.npmmirror.com');expect(selected.env.HTTPS_PROXY).toBeUndefined();
    expect(selected.fallback?.env.HTTPS_PROXY).toBe('http://127.0.0.1:7897');
    await service.nodeInstallNetwork();expect(transport).toHaveBeenCalledTimes(2);
    await service.save({...DEFAULT_LAUNCHER_NETWORK,npmDownloadRoute:'registry'});
    expect((await service.nodeInstallNetwork()).registry).toBe('https://registry.npmjs.org');expect(transport).toHaveBeenCalledTimes(2);
    await service.save({...DEFAULT_LAUNCHER_NETWORK,npmRegistry:'https://custom.example'});
    const custom = await service.nodeInstallNetwork();
    expect(custom.registry).toBe('https://custom.example');expect(transport).toHaveBeenCalledTimes(2);
    expect(custom.fallback).toMatchObject({ registry: 'https://registry.npmjs.org', env: { HTTPS_PROXY: 'http://127.0.0.1:7897' } });
  });
  it('keeps a mirror fallback when the official metadata route wins, with the fallback destination proxy', async () => {
    const proxySession = scope();
    proxySession.resolveProxy.mockImplementation(async (url?: string) => url?.includes('npmmirror') ? 'DIRECT' : 'PROXY 127.0.0.1:7897');
    const service = new LauncherNetwork(await temporary(), () => undefined, () => proxySession as unknown as Session); await service.init();
    transport.mockImplementation(async (url: string) => new Response(url.includes('npmmirror') ? 'unavailable' : '{"name":"zod","versions":{"4.0.0":{}}}', { status: url.includes('npmmirror') ? 503 : 200 }));
    const selected = await service.nodeInstallNetwork();
    expect(selected.registry).toBe('https://registry.npmjs.org');
    expect(selected.env.HTTPS_PROXY).toBe('http://127.0.0.1:7897');
    expect(selected.fallback?.registry).toBe('https://registry.npmmirror.com');
    expect(selected.fallback?.env.HTTPS_PROXY).toBeUndefined();
  });
  it('honors DIRECT as the first PAC choice and removes stale proxy variables from children', async () => {
    const proxySession = scope(); proxySession.resolveProxy.mockResolvedValue('DIRECT; PROXY 127.0.0.1:7897');
    const service = new LauncherNetwork(await temporary(), () => undefined, () => proxySession as unknown as Session); await service.init();
    const env = await service.environment({ proxy:'http://stale:8', npm_config_noproxy:'*', HTTPS_PROXY:'http://stale:8' });
    expect(env.HTTPS_PROXY).toBeUndefined(); expect(env.proxy).toBeUndefined(); expect(env.npm_config_noproxy).toBeUndefined();
    transport.mockResolvedValue(new Response('{}'));
    expect(await service.test()).toContain('DIRECT');
  });
  it('applies and persists changes, aborts old requests, reloads after restart, and derives private command environments', async () => {
    const root = await temporary(); const session = scope(); const changed = vi.fn();
    const service = new LauncherNetwork(root, changed, () => session as unknown as Session); await service.init();
    let requestSignal: AbortSignal | undefined;
    transport.mockImplementation(async (_url, input: { signal: AbortSignal }) => { requestSignal = input.signal; return new Response('{}'); });
    await service.fetch('https://registry.npmjs.org/-/ping', { redirect: 'manual', signal: new AbortController().signal });
    await service.save({ ...DEFAULT_LAUNCHER_NETWORK, proxyMode: 'custom', npmRegistry: 'https://registry.npmmirror.com', pythonIndex: 'https://pypi.tuna.tsinghua.edu.cn/simple' });
    expect(requestSignal?.aborted).toBe(true); expect(service.state().revision).toBe(1); expect(changed).toHaveBeenCalledOnce();
    expect(session.setProxy).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:7897' }));
    const env = await service.environment({ DSH_HOME: 'private-home', HTTP_PROXY: 'http://old:8', npm_config_registry: 'old', Path: 'tool-path' });
    expect(env).toMatchObject({ DSH_HOME: 'private-home', HTTP_PROXY: 'http://127.0.0.1:7897', npm_config_registry: 'https://registry.npmmirror.com', NO_PROXY: 'localhost,127.0.0.1,::1' });
    const reopened = new LauncherNetwork(root, () => undefined, () => scope() as unknown as Session); await reopened.init();
    expect(reopened.state().settings).toEqual(service.state().settings);
    await reopened.save({ ...reopened.state().settings, proxyMode: 'direct' });
    expect((await reopened.environment(env)).HTTP_PROXY).toBeUndefined();
    expect(JSON.parse(await readFile(path.join(root, 'network.json'), 'utf8')).proxyMode).toBe('direct');
  });
  it('preserves corrupt configuration and refuses credential-bearing or downgrade endpoints', async () => {
    const root = await temporary(); await writeFile(path.join(root, 'network.json'), '{broken');
    const service = new LauncherNetwork(root, () => undefined, () => scope() as unknown as Session); await service.init();
    expect(service.state().error).toBeTruthy(); expect(await readFile(path.join(root, 'network.json'), 'utf8')).toBe('{broken');
    for (const patch of [{ npmRegistry: 'http://registry.npmjs.org' }, { proxyUrl: 'http://name:secret@127.0.0.1:7897' }, { githubMirror: 'custom', githubMirrorUrl: 'javascript:alert(1)' }])
      expect(() => validateLauncherNetwork({ ...DEFAULT_LAUNCHER_NETWORK, ...patch })).toThrow();
  });
  it('falls back only for GitHub resources, cancels rejected bodies and keeps primary npm metadata primary', async () => {
    const service = new LauncherNetwork(await temporary(), () => undefined, () => scope() as unknown as Session); await service.init();
    const cancel = vi.fn(); transport.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { status: 403 })).mockResolvedValueOnce(new Response('{"ok":true}'));
    expect(await service.json('https://api.github.com/repos/deepseek-ai/deepseek-harness/releases')).toEqual({ ok: true });
    expect(cancel).toHaveBeenCalledOnce(); expect(transport.mock.calls[1]?.[0]).toContain('https://gh-proxy.com/https://api.github.com');
    expect(service.githubCandidates(DSH_NPM_METADATA)).toEqual([DSH_NPM_METADATA]);
    expect((await service.environment()).HTTP_PROXY).toBe('http://127.0.0.1:7897');
  });
  it('revalidates cached metadata on its working route and clears validators when global routing changes', async () => {
    const proxy = scope();
    const service = new LauncherNetwork(await temporary(), () => undefined, () => proxy as unknown as Session);
    await service.init();
    const github = 'https://api.github.com/repos/deepseek-ai/deepseek-harness/releases';
    transport.mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response('[{"release":1}]', { headers: { etag: '"catalogue-1"' } }));
    expect(await service.json(github, undefined, true)).toEqual([{ release: 1 }]);
    const working = transport.mock.calls[1]![0];
    transport.mockClear();
    transport.mockResolvedValueOnce(new Response(null, { status: 304 }));
    expect(await service.json(github, undefined, true)).toEqual([{ release: 1 }]);
    expect(transport).toHaveBeenCalledExactlyOnceWith(working, expect.objectContaining({ headers: expect.objectContaining({ 'If-None-Match': '"catalogue-1"' }) }));

    await service.patch({ proxyMode: 'custom', proxyUrl: 'http://127.0.0.1:8888', githubMirror: 'direct' });
    transport.mockClear();
    transport.mockResolvedValueOnce(new Response('[{"release":2}]'));
    expect(await service.json(github, undefined, true)).toEqual([{ release: 2 }]);
    expect(transport.mock.calls[0]![0]).toBe(github);
    expect(transport.mock.calls[0]![1].headers).not.toHaveProperty('If-None-Match');
    expect(proxy.setProxy).toHaveBeenLastCalledWith(expect.objectContaining({ proxyRules: 'http://127.0.0.1:8888' }));
  });
  it('identifies the responding host and distinguishes an HTTP denial from a rate limit', async () => {
    const service = new LauncherNetwork(await temporary(), () => undefined, () => scope() as unknown as Session);
    await service.init();
    const github = 'https://api.github.com/repos/deepseek-ai/deepseek-harness/releases/tags/dsh-v0.2.2-rc.2';
    await service.patch({ githubMirror: 'gh-proxy' });
    transport.mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } }));
    await expect(service.json(github)).rejects.toThrow('gh-proxy.com 拒绝访问（HTTP 403）；api.github.com 请求受限（HTTP 403）');
    transport.mockResolvedValueOnce(new Response(null, { status: 429 }));
    await expect(service.json(DSH_NPM_METADATA)).rejects.toThrow('registry.npmjs.org 请求受限（HTTP 429）');
  });
  it('uses the selected npm mirror for tarball bytes, falls back on transport failure, and leaves official integrity metadata canonical', async () => {
    const service = new LauncherNetwork(await temporary(), () => undefined, () => scope() as unknown as Session); await service.init();
    await service.save({ ...DEFAULT_LAUNCHER_NETWORK, npmRegistry: 'https://registry.npmmirror.com' });
    transport.mockRejectedValueOnce(new Error('mirror unavailable')).mockResolvedValueOnce(new Response('package-bytes'));
    const canonical = release('0.2.0-rc.2').dist.tarball;
    expect(await (await service.fetch(canonical, { redirect: 'manual', signal: new AbortController().signal })).text()).toBe('package-bytes');
    expect(transport.mock.calls.map(call => call[0])).toEqual(['https://registry.npmmirror.com/@deepseek-ai/dsh/-/dsh-0.2.0-rc.2.tgz', canonical]);
    expect(parseOfficialNpmVersions(npm).packages['0.2.0-rc.2']?.tarball).toBe(canonical);
  });
});
describe('official executable release catalogue', () => {
  it('shares one journaled sync across callers, reports source progress, and automatically skips a fresh catalogue', async () => {
    const root = await temporary();
    vi.mocked(app.getPath).mockReturnValue(root);
    const network = new LauncherNetwork(root, () => undefined, () => scope() as unknown as Session);
    await network.init();
    const launcher = new DshLauncher(() => undefined, undefined, network);
    const request = Reflect.get(launcher, 'handle').bind(launcher) as (input: DshLauncherRequest) => Promise<DshLauncherResponse>;
    let finishGithub!: (response: Response) => void;
    const githubPending = new Promise<Response>(resolve => { finishGithub = resolve; });
    transport.mockImplementation((url: string) => url === DSH_NPM_METADATA ? Promise.resolve(Response.json(npm)) : githubPending);
    try {
      await Reflect.get(launcher, 'initialization');
      const responses = await Promise.all([
        request({ type: 'versions.refresh', ifStale: true }), request({ type: 'versions.refresh' }), request({ type: 'versions.refresh' }),
      ]);
      const first = responses[0]!;
      if (!first.ok || !first.operationId) throw Error('Expected a tracked refresh.');
      expect(responses).toEqual([first, first, first]);
      await vi.waitFor(() => expect(launcher.state().operations).toMatchObject([{ id: first.operationId, phase: 'catalogue-waiting-github', progress: 50 }]));
      expect(await request({ type: 'versions.refresh', ifStale: true })).toEqual(first);
      const version = '0.2.0-rc.2';
      finishGithub(Response.json([{ tag_name: `dsh-v${version}`, html_url: `https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v${version}` }]));
      await vi.waitFor(() => expect(launcher.state().operations).toMatchObject([{ id: first.operationId, status: 'succeeded' }]));
      expect(launcher.state().versions).toMatchObject({ stale: false, entries: [{ version }] });
      expect(await request({ type: 'versions.refresh', ifStale: true })).toEqual({ ok: true });
      expect(transport).toHaveBeenCalledTimes(2);

      transport.mockImplementation(async (url: string) => url === DSH_NPM_METADATA ? Response.json(npm) : new Response(null, { status: 503 }));
      await request({ type: 'versions.refresh' });
      await vi.waitFor(() => expect(launcher.state().operations[0]).toMatchObject({ status: 'failed', error: expect.stringContaining('GitHub') }));
      expect(launcher.state().versions).toMatchObject({ stale: true, entries: [{ version }] });
      expect(await request({ type: 'versions.refresh', ifStale: true })).toEqual({ ok: true });
      expect(launcher.state().operations).toHaveLength(2);
    } finally {
      finishGithub(Response.json([]));
      await launcher.shutdown();
    }
  });
  it('sorts actual prerelease versions numerically and rejects substituted tarballs without treating source archives as runtimes', () => {
    const result = parseOfficialNpmVersions(npm);
    expect(result.rows.map(row => row.version)).toEqual(['0.2.1-alpha.10', '0.2.1-alpha.2', '0.2.0-rc.2']);
    expect(result.rows.find(row => row.recommended)?.version).toBe('0.2.0-rc.2');
    const invalid = { ...release('0.2.0-rc.2'), dist: { integrity: sri, tarball: 'https://registry.npmjs.org/another/-/bad.tgz' } };
    expect(() => parseOfficialNpmVersions({ ...npm, versions: { '0.2.0-rc.2': invalid } })).toThrow();
  });
  it('merges official release notes, survives restart and provides cached versions during an outage', async () => {
    const root = await temporary(); const changed = vi.fn();
    const json = vi.fn(async (url: string) => url === DSH_NPM_METADATA ? npm : [{ tag_name: 'dsh-v0.2.1-alpha.2', body: 'Official alpha notes', html_url: 'https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.1-alpha.2' }]);
    const service = new OfficialVersionCatalogue({ rootPath: root, json, onChanged: changed }); await service.init(); await service.refresh();
    expect(service.state().source).toBe('github-npm'); expect(service.state().entries.find(row => row.version === '0.2.1-alpha.2')?.notes).toBe('Official alpha notes');
    const reopened = new OfficialVersionCatalogue({ rootPath: root, json: async () => { throw Error('offline'); }, onChanged: changed }); await reopened.init();
    expect(reopened.isFresh()).toBe(true);
    await expect(reopened.refresh()).rejects.toThrow('offline');
    expect(reopened.state()).toMatchObject({ source: 'cache', stale: true }); expect(reopened.state().entries).toHaveLength(1);
    expect(service.state().entries.map(row => row.version)).toEqual(['0.2.1-alpha.2']);
  });
  it('keeps verified releases when GitHub is unavailable and refuses npm-only installation or a substituted release tag', async () => {
    const root = await temporary();
    const github = { tag_name: 'dsh-v0.2.0-rc.2', html_url: 'https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.0-rc.2' };
    let offline = false;
    const json = vi.fn(async (url: string) => {
      if (url === DSH_NPM_METADATA) return npm;
      if (offline) throw Error('GitHub unavailable');
      return url.includes('/tags/') ? github : [github];
    });
    const service = new OfficialVersionCatalogue({ rootPath: root, json, onChanged: () => undefined }); await service.refresh();
    offline = true; await expect(service.refresh()).rejects.toThrow('GitHub unavailable');
    expect(service.state()).toMatchObject({ stale: true, entries: [{ version: '0.2.0-rc.2' }] });
    await expect(service.release('0.2.0-rc.2')).rejects.toThrow('GitHub unavailable');
    offline = false; json.mockClear();
    await expect(service.release('0.2.1-alpha.2')).rejects.toThrow('GitHub Release');
    expect(json).toHaveBeenCalledOnce();
    github.tag_name = 'desktop-v0.2.0-rc.2';
    await expect(service.release('0.2.0-rc.2')).rejects.toThrow('GitHub Release');
  });
  it('installs from a recently verified exact catalogue entry and revalidates disk-only entries', async () => {
    const version = '0.2.0-rc.2';
    const root = await temporary();
    const github = { tag_name: `dsh-v${version}`, html_url: `https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v${version}` };
    const json = vi.fn(async (url: string) => url === DSH_NPM_METADATA ? npm : [github]);
    const service = new OfficialVersionCatalogue({ rootPath: root, json, onChanged: () => undefined });
    await service.refresh();
    json.mockReset().mockRejectedValue(Error('HTTP 429'));
    expect(await service.release(version)).toEqual({ version, tarball: release(version).dist.tarball, integrity: sri, nodeRange: release(version).engines.node });
    const cancelled = AbortSignal.abort(new Error('cancelled'));
    await expect(service.release(version, cancelled)).rejects.toThrow('cancelled');
    expect(json).not.toHaveBeenCalled();
    await expect(service.release('0.2.1-alpha.2')).rejects.toThrow('GitHub: HTTP 429');
    expect(json).toHaveBeenCalledOnce();
    const reopened = new OfficialVersionCatalogue({ rootPath: root, json, onChanged: () => undefined });
    await reopened.init();
    await expect(reopened.release(version)).rejects.toThrow('GitHub: HTTP 429');
    expect(json).toHaveBeenCalledTimes(2);
  });
  it('resolves the exact official Web package only after confirming its GitHub Release', async () => {
    const version = '0.2.0-rc.2'; const json = vi.fn(async (url: string) => url.includes('/releases/tags/')
      ? { tag_name: `dsh-v${version}`, html_url: `https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v${version}` } : release(version));
    const service = new OfficialVersionCatalogue({ rootPath: await temporary(), json, onChanged: () => undefined });
    expect(await service.release(version)).toMatchObject({ version, integrity: sri });
    expect(json.mock.calls.map(call => call[0])).toEqual([
      `https://api.github.com/repos/deepseek-ai/deepseek-harness/releases/tags/dsh-v${version}`, `${DSH_NPM_METADATA}/${version}`,
    ]);
  });
});
