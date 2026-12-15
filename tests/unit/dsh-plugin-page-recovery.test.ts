import { expect, it, vi } from 'vitest';

const target = 'demo', version = '1.2.3';
const conflict = { application: 'failed', changed: false, stage: 'install',
  packageResult: { kind: 'permission', output: 'EPERM: operation not permitted, rename sensitive-local-path' } };
async function scenario(first: object, approvedBuilds?: string[]) {
  const modulePath = '../../resources/dsh-bridge/plugin-page.js';
  const { managePluginPage } = await import(modulePath);
  let installed = false;
  const manager = {
    listBundles: vi.fn(async () => installed ? [{ name: target, installed: true, version, enabled: true, rows: [] }] : []),
    inspect: vi.fn(async () => ({ status: 'accepted', name: target, version, bundle: true })),
    installBundle: vi.fn().mockResolvedValueOnce(first).mockImplementation(async () => {
      installed = true;
      return { application: 'applied', stage: 'enable', changed: true };
    }),
  };
  const result = await managePluginPage({ get: (name: string) => name === 'pluginManager' ? manager : undefined },
    { action: 'install', target, spec: target, version, approvedBuilds }, new AbortController().signal);
  return { result, manager };
}

it('rechecks the package and retries a rolled back Windows sharing failure once', async () => {
  const { manager, result } = await scenario(conflict);
  expect(manager.inspect).toHaveBeenCalledTimes(2);
  expect(manager.installBundle).toHaveBeenCalledTimes(2);
  expect(manager.installBundle.mock.calls[0]![1].requestId).not.toBe(manager.installBundle.mock.calls[1]![1].requestId);
  expect(result).toMatchObject({ retriedAfterFileLock: true, application: 'applied', verified: true });
});

it('does not replay partial changes, rejected builds, persistent access errors or approved scripts', async () => {
  for (const first of [{ ...conflict, changed: true }, { ...conflict, pendingBuilds: ['demo'] },
    { ...conflict, packageResult: { kind: 'permission', output: 'EACCES permission denied' } },
    { ...conflict, packageResult: { kind: 'integrity', output: 'EINTEGRITY' } }]) {
    const { manager, result } = await scenario(first);
    expect(manager.installBundle).toHaveBeenCalledTimes(1);
    expect(result.application).toBe('failed');
    expect(JSON.stringify(result)).not.toContain('sensitive-local-path');
  }
  expect((await scenario(conflict, ['approved'])).manager.installBundle).toHaveBeenCalledTimes(1);
});
