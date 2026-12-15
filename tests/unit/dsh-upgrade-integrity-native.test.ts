import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, readFile, writeFile, appendFile, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { DshLauncher } from '../../src/main/dsh/launcher';
import { cuaDiagnostic } from '../../src/main/dsh/runtime-program';
import type { InstanceService } from '../../src/main/dsh/instance-service';
import type { RuntimeService } from '../../src/main/dsh/runtime-service';
import type { OperationStore } from '../../src/main/dsh/operations';
import type { LauncherNetwork } from '../../src/main/dsh/launcher-network';
import { dshRuntimeSchema } from '../../src/shared/dsh-launcher';
import { removeAcceptanceRoot } from '../../scripts/bot-acceptance-cleanup-lib.mjs';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { getPath: () => env.userData, getAppPath: () => process.cwd(), isPackaged: false },
  BrowserWindow: class {}, dialog: {}, ipcMain: {}, shell: {}, net: {}, nativeImage: {}, session: {},
}));

// Explicit opt-in. Copy only sealed programs and their manifests, never existing profiles.
async function copyArtifact(directory: string) {
  const runtime = dshRuntimeSchema.parse(JSON.parse(await readFile(path.join(directory, 'artifact.json'), 'utf8')));
  const target = path.join(env.userData, 'dsh/runtimes', runtime.id);
  await mkdir(target, { recursive: true });
  for (const name of ['artifact.json','seal.json']) await copyFile(path.join(directory, name), path.join(target, name));
  const program = path.join(target, 'program');
  await promisify(execFile)('robocopy.exe', [path.join(directory, 'program'), program, '/E', '/XJ', '/SL', '/R:2', '/W:1',
    '/MT:12', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/XF', path.basename(cuaDiagnostic)], { windowsHide: true })
    .catch(error => { if (error.code !== 1) throw error; });
  const log = path.join(program, cuaDiagnostic);
  await mkdir(path.dirname(log), { recursive: true });
  await writeFile(log, 'Synthetic CUA startup diagnostic');
  return { runtime, log };
}

const from = process.env.WORLDLINEBOX_DSH_TEST_FROM_ARTIFACT;
const to = process.env.WORLDLINEBOX_DSH_TEST_TO_ARTIFACT;
it.runIf(process.platform === 'win32' && !!from && !!to)('verifies both real installations and upgrades only the second profile through the companion launcher with CUA diagnostics', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'worldlinebox-bot-real-'));
  env.userData = path.join(root, 'electron-profile');
  await mkdir(env.userData);
  await writeFile(path.join(root, '.worldlinebox-acceptance.json'), JSON.stringify({ kind: 'native-upgrade-fixture', ownerPid: process.pid }));
  vi.spyOn(DshLauncher.prototype as unknown as { init(): Promise<void> }, 'init').mockResolvedValue();
  const launcher = new DshLauncher(() => undefined);
  const instances = Reflect.get(launcher, 'instances') as InstanceService;
  const runtimes = Reflect.get(launcher, 'runtimes') as RuntimeService;
  const operations = Reflect.get(launcher, 'operations') as OperationStore;
  vi.spyOn(Reflect.get(launcher, 'network') as LauncherNetwork, 'environment').mockImplementation(async base => ({ ...base }));
  try {
    const source = await copyArtifact(from!), target = await copyArtifact(to!);
    await writeFile(path.join(env.userData, 'dsh/runtimes.json'), JSON.stringify([source.runtime, target.runtime]));
    await operations.init(); await runtimes.init(); await instances.init();
    const caller = await instances.create('Shared', target.runtime.id);
    await instances.selectExecutionInstance(caller.id);
    const host = await instances.ensureHost(caller.id);
    const other = await instances.create('Personal', source.runtime.id);
    const file = path.join(other.workspacePath, 'keep.txt');
    await writeFile(file, 'retained workspace');
    const signal = AbortSignal.timeout(600000);
    const launch = (args: Record<string, unknown>) => launcher.manageForCompanion('dsh_launcher', args, caller.id, signal);
    expect(await launch({ type: 'instance.diagnose', instanceId: other.id }))
      .toMatchObject({ native: 'offline', blocked: false, protected: false, workbench: false });
    const complete = async (args: Record<string, unknown>) => {
      const start = await launch(args) as { operationId: string };
      expect(start).toHaveProperty('operationId');
      await operations.waitFor(start.operationId);
      const result = await launch({ type: 'operation.status', operationId: start.operationId });
      expect(result, JSON.stringify(result)).toMatchObject({ status: 'succeeded' });
    };
    await complete({ type: 'runtime.verify', runtimeId: source.runtime.id });
    await complete({ type: 'runtime.verify', runtimeId: target.runtime.id });
    // Exercise an existing profile, not just the first boot of an empty Home.
    const previous = await instances.ensureHost(other.id);
    const installed = await previous.request('/plugins', { action: 'add',
      spec: 'file:' + path.resolve('resources/dsh-demo-plugins/palette').replaceAll('\\', '/') }, signal, 120000);
    expect(installed).toMatchObject({ application: 'applied' });
    await instances.stop(other.id);
    await appendFile(target.log, '\nFirstChanceException');
    await complete({ type: 'instance.upgrade-official', instanceId: other.id, expectedRuntimeId: source.runtime.id, version: target.runtime.version });
    expect(instances.get(other.id)).toMatchObject({ runtimeId: target.runtime.id, status: 'stopped', browserPartition: other.browserPartition });
    expect(await readFile(file, 'utf8')).toBe('retained workspace');
    expect(instances.snapshots()).toContainEqual(expect.objectContaining({ instanceId: other.id, runtimeId: source.runtime.id }));
    expect(await launcher.manageForCompanion('dsh_plugins_read', { action: 'detail', instanceId: other.id, target: 'ui-cua' }, caller.id, signal))
      .toMatchObject({ data: { target: 'ui-cua' } });
    expect(await launcher.manageForCompanion('dsh_plugins_read', { action: 'detail', instanceId: other.id, target: '@worldlinebox-demo/palette' }, caller.id, signal))
      .toMatchObject({ data: { installed: true, enabled: true, version: '1.0.0' } });
    expect(instances.executionInstance()?.id).toBe(caller.id);
    expect((await instances.ensureHost(caller.id)).pid).toBe(host.pid);
  } finally {
    await launcher.shutdown();
    vi.restoreAllMocks();
    await removeAcceptanceRoot(root, process.pid);
  }
}, 1200000);
