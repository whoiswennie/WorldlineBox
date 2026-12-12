import { mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dshLauncherRequestSchema, type DshOperation } from '../../src/shared/dsh-launcher';
import { OperationStore, type OperationContext } from '../../src/main/dsh/operations';
import { removeManaged } from '../../src/main/dsh/files';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await removeManaged(os.tmpdir(), root); });

function waitForCancellation(operation: OperationContext): Promise<void> {
  if (operation.signal.aborted) return Promise.reject(operation.signal.reason);
  return new Promise((_resolve, reject) => {
    operation.signal.addEventListener('abort', () => reject(operation.signal.reason), { once: true });
  });
}

describe('DSH operation history cleanup', () => {
  it('cancels work still writing its first journal entry and refuses new work during shutdown', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'worldlinebox-dsh-history-')); roots.push(root);
    const operations = new OperationStore(root, () => undefined);
    await operations.init();
    const work = vi.fn(async () => undefined);
    const starting = operations.run('instance.start', 'Starting', 'a', work);
    await operations.shutdown();
    const id = await starting;
    await operations.settle();
    expect(work).not.toHaveBeenCalled();
    expect(JSON.parse(await readFile(path.join(root, 'operations.json'), 'utf8'))).toMatchObject([{ id, status: 'cancelled' }]);
    await expect(operations.run('instance.start', 'Late start', 'a', work)).rejects.toThrow('closing');
  });

  it('retains a running instance lock when the journal reaches its history limit', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'worldlinebox-dsh-history-')); roots.push(root);
    const operations = new OperationStore(root, () => undefined);
    await operations.init();
    const first = await operations.run('instance.start', 'Starting', 'a', waitForCancellation);
    try {
      // Simulate newer finished records without writing hundreds of journal snapshots.
      const history = Reflect.get(operations, 'records') as DshOperation[];
      for (let i = 0; i < 299; i++) history.unshift({ id: `finished-${i}`, kind: 'runtime.verify', label: 'Verified', status: 'succeeded', phase: 'completed', startedAt: '2026-10-12T00:00:00Z' });
      await operations.run('runtime.verify', 'Verify', undefined, async () => undefined);
      expect(operations.isInstanceInUse('a')).toBe(true);
      expect(operations.runningId('instance.start')).toBe(first);
      expect(operations.list()).toHaveLength(300);
    } finally { await operations.shutdown(); }
  });
  it('keeps legacy imports in history without retrying unreviewed links and preserves new checksums', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'worldlinebox-dsh-history-')); roots.push(root);
    const legacyRequest = { type: 'pack.import-url', manifestUrl: 'https://example.invalid/manifest.json' };
    expect(dshLauncherRequestSchema.safeParse(legacyRequest).success).toBe(false);
    const request = { ...legacyRequest, reviewedManifestSha256: 'a'.repeat(64) };
    expect(dshLauncherRequestSchema.parse(request)).toEqual(request);
    const record = { kind: 'pack.import-url', label: 'Import', status: 'failed', phase: 'failed', startedAt: '2026-10-12T00:00:00Z' };
    await writeFile(path.join(root, 'operations.json'), JSON.stringify([
      { ...record, id: 'current', retryRequest: request }, { ...record, id: 'legacy', retryRequest: legacyRequest },
    ]));
    const operations = new OperationStore(root, () => undefined);
    await operations.init();
    expect(operations.list()).toHaveLength(2);
    expect(() => operations.retryRequest('legacy')).toThrow('cannot be retried');
    expect(operations.retryRequest('current')).toEqual(request);
  });
  it('deletes terminal records and their own logs while keeping queued/running work and managed data', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'worldlinebox-dsh-history-')); roots.push(root);
    const directory = path.join(root, 'operations'); await mkdir(directory);
    await writeFile(path.join(directory, 'operations.json'), JSON.stringify([{ id: 'interrupted', kind: 'runtime.import', label: 'old interrupted task', status: 'running', phase: 'preparing', startedAt: '2026-10-12T00:00:00Z' }]));
    await writeFile(path.join(directory, 'interrupted.log'), 'previous session');
    for (const area of ['runtimes', 'cache', 'instances', 'packs', 'snapshots']) { await mkdir(path.join(root, area)); await writeFile(path.join(root, area, 'marker'), area); }
    const operations = new OperationStore(directory, () => undefined); await operations.init();
    const succeeded = await operations.run('runtime.verify', 'verified', undefined, async op => { await op.log('verified'); });
    const failed = await operations.run('runtime.download', 'failed', undefined, async op => { await op.log('failed'); throw new Error('Invalid URL'); });
    await operations.settle();
    const cancelled = await operations.run('runtime.download', 'cancelled', undefined, async op => { await op.log('cancelled'); await waitForCancellation(op); });
    operations.cancel(cancelled); await operations.settle();
    const queued = await operations.run('runtime.download', 'queued', undefined, async op => { await op.log('queued'); await waitForCancellation(op); });
    const running = await operations.run('instance.start', 'running', 'instance-a', async op => { await op.update('starting'); await op.log('running'); await waitForCancellation(op); });
    expect(await operations.clearFinished()).toBe(4);
    expect(operations.list().map(item => item.id).sort()).toEqual([queued, running].sort());
    expect((JSON.parse(await readFile(path.join(directory, 'operations.json'), 'utf8')) as DshOperation[]).map(item => item.id).sort()).toEqual([queued, running].sort());
    expect(await readdir(directory)).not.toEqual(expect.arrayContaining([`${succeeded}.log`, `${failed}.log`, `${cancelled}.log`, 'interrupted.log']));
    expect(await readFile(path.join(directory, `${queued}.log`), 'utf8')).toContain('queued');
    expect(await readFile(path.join(directory, `${running}.log`), 'utf8')).toContain('running');
    for (const area of ['runtimes', 'cache', 'instances', 'packs', 'snapshots']) expect(await readFile(path.join(root, area, 'marker'), 'utf8')).toBe(area);
    expect(await operations.clearFinished()).toBe(0);
    await operations.shutdown();
    expect(operations.list().every(item => item.status === 'cancelled')).toBe(true);
  });

  it('accepts only the typed terminal cleanup command, never arbitrary ids, paths or running-status selectors', () => {
    expect(dshLauncherRequestSchema.safeParse({ type: 'runtime.download' }).success).toBe(false);
    expect(dshLauncherRequestSchema.safeParse({ type: 'instance.switch-start', instanceId: 'native' }).success).toBe(false);
    expect(dshLauncherRequestSchema.safeParse({ type: 'operation.clear-finished' }).success).toBe(true);
    for (const extra of [{ operationId: 'running' }, { path: '../instances' }, { status: 'running' }]) {
      expect(dshLauncherRequestSchema.safeParse({ type: 'operation.clear-finished', ...extra }).success).toBe(false);
    }
  });
});
