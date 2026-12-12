import { describe, expect, it, vi } from 'vitest';

import { createDomainAHostHandlers } from '../../src/automation/handlers/domain-a-host-handlers';

const report = {
  libraryDirectory: 'studio', newLocal: 1, newRemote: 0, uploads: 1, downloads: 0,
  remoteDeletes: 0, localRecycles: 1, conflicts: 0,
  capabilities: {
    auth: 'basic' as const, supportsContentTransfer: true, supportsDepthInfinity: false,
    supportsEtagIfMatch: true, supportsMove: true, supportsLock: false,
  },
};

function fixture(action: 'accept' | 'cancel' | 'rebind') {
  let serverId = 'one';
  const calls: string[] = [];
  const confirmRun = vi.fn(async () => {
    if (action === 'rebind') serverId = 'two';
    return action !== 'cancel';
  });
  const handlers = createDomainAHostHandlers({
    workerClient: {
      async request(command) {
        calls.push(command.type);
        if (command.type === 'sync.preview') return { ok: true, type: 'sync.previewed', report };
        if (command.type === 'sync.run') return { ok: true, type: 'sync.completed', report, conflicts: [] };
        throw new Error(command.type);
      },
    },
    syncRepo: {
      readSyncBindings: () => ({ studio: { serverId } }),
      resolveSyncServerCredentials: id => ({ baseUrl: 'https://' + id + '.example', allowInsecureTls: false }),
      syncDeviceId: () => 'device',
      confirmRun,
    },
  });
  return { calls, confirmRun, handlers };
}

describe('asset manager automation sync consent', () => {
  it('does not prompt or write during a dry run', async () => {
    const { handlers, calls, confirmRun } = fixture('accept');
    await expect(handlers.syncRun({ libraryId: 'studio', dryRun: true })).resolves.toMatchObject({
      dryRun: true, uploadCount: 1, localRecycleCount: 1,
    });
    expect(confirmRun).not.toHaveBeenCalled();
    expect(calls).toEqual(['sync.preview']);
  });

  it.each(['cancel', 'rebind'] as const)('stops before the write on %s', async action => {
    const { handlers, calls, confirmRun } = fixture(action);
    await expect(handlers.syncRun({ libraryId: 'studio' })).rejects.toMatchObject({
      publicError: { code: 'CANCELLED' },
    });
    expect(confirmRun).toHaveBeenCalledWith('studio', report);
    expect(calls).toEqual(['sync.preview']);
  });

  it('executes once after the preview is approved', async () => {
    const { handlers, calls, confirmRun } = fixture('accept');
    await expect(handlers.syncRun({ libraryId: 'studio' })).resolves.toMatchObject({ status: 'completed' });
    expect(confirmRun).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['sync.preview', 'sync.run']);
  });
});
