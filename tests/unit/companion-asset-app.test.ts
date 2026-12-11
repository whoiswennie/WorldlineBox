import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createCompanionAssetApp } from '../fixtures/companion-asset-app';
import { McpClientCredentialStore } from '../../src/main/mcp-client-credentials';
import { companionAssetArgumentsSchema } from '../../src/shared/companion-apps';
import { emptyDesktopUserState } from '../../src/shared/desktop-user-state';
import { createAssetManagerAutomation } from '../../src/main/asset-manager-automation';

it('starts the existing MCP automatically and creates, imports and searches real libraries without credentials or desktop clicks', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'wlb-app-assets-'));
  const fixture = await createCompanionAssetApp(root), scope = { companionId: 'alice', companionName: 'Alice', conversationId: 'chat', topicId: 'topic' }, signal = AbortSignal.timeout(60_000);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await fixture.app.execute(scope, { action: 'call', name, arguments: args }, signal) as { isError?: boolean; structuredContent: { ok: boolean; result: Record<string, unknown> }; content: unknown };
    expect(result.isError, JSON.stringify(result)).not.toBe(true); expect(result.structuredContent.ok, JSON.stringify(result)).toBe(true);
    return result.structuredContent.result;
  };
  try {
    expect(fixture.server.snapshot().runtime.status).toBe('stopped');
    await expect(fixture.app.execute(scope, { action: 'tools', query: '', offset: 0, limit: 5 }, signal)).rejects.toThrow('先在');
    expect(fixture.server.snapshot().runtime.status).toBe('stopped');
    await Promise.all([fixture.app.connect(scope, signal), fixture.app.connect(scope, signal)]);
    expect(fixture.server.snapshot().runtime.status).toBe('running'); expect(fixture.server.snapshot().credentials).toHaveLength(1);
    const catalog = await fixture.app.execute(scope, { action: 'tools', query: 'library_create', offset: 0, limit: 5 }, signal);
    expect(JSON.stringify(catalog)).toContain('worldlinebox_library_create'); expect(JSON.stringify(catalog)).not.toContain('inputSchema');
    const described = await fixture.app.execute(scope, { action: 'describe', names: ['worldlinebox_library_create'] }, signal); expect(JSON.stringify(described)).toContain('selectedParentPath');
    const parent = path.join(root, 'user-selected'); await mkdir(parent);
    const created = await call('worldlinebox_library_create', { displayName: '伙伴资料', selectedParentPath: parent, idempotencyKey: 'create-once' });
    const libraryId = created.libraryId as string; expect(libraryId).toBeTruthy();
    const library = fixture.libraries.listLibraries().find(item => item.libraryId === libraryId)!; expect(path.dirname(library.libraryPath)).toBe(parent);
    const sources = [path.join(root, '项目需求.md'), path.join(root, '研究笔记.txt')]; await Promise.all(sources.map((file, index) => writeFile(file, 'Owned application task ' + index)));
    const imported = await call('worldlinebox_file_import', { libraryId, sourceKind: 'files', sourcePaths: sources, idempotencyKey: 'import-once' }); expect(imported.status).toBe('completed');
    const listed = await call('worldlinebox_asset_search', { libraryId, query: '项目', offset: 0, limit: 20 }); expect(JSON.stringify(listed)).toContain('项目需求');
    expect(fixture.libraries.listLibraries()).toHaveLength(1);
    await fixture.server.stop();
    expect((await call('worldlinebox_library_list_open', {})).libraries).toHaveLength(1);
    expect(fixture.server.snapshot().credentials).toHaveLength(1);
    const stored = JSON.parse(await readFile(path.join(root, 'mcp-client-credentials.json'), 'utf8'));
    expect(stored.credentials[0].tokenCiphertext).toBeTruthy(); expect(JSON.stringify(stored)).not.toContain('Bearer');
    const reopened = new McpClientCredentialStore(root);
    expect(reopened.managedConnection('companion-assets:alice', 'Alice', false).credentialId).toBe(fixture.server.snapshot().credentials[0]!.credentialId);
    const credential = fixture.server.snapshot().credentials[0]!; await fixture.server.revokeCredential(credential.credentialId);
    await expect(call('worldlinebox_library_list_open', {})).rejects.toThrow('撤销');
    await fixture.app.connect(scope, signal); expect((await call('worldlinebox_library_list_open', {})).libraries).toHaveLength(1);
    const evidence = path.resolve('artifacts/companion-apps'); await mkdir(evidence, { recursive: true });
    await writeFile(path.join(evidence, 'mcp-result.json'), JSON.stringify({ passed: true, actualMcpHttp: true, actualPermissionBroker: true, actualWorkerHandlers: true, createdLibrary: library.libraryPath, importedFiles: sources.length, stoppedServiceReconnected: true, credentialRevocationRespected: true }, null, 2));
  } finally { await fixture.close(); }
}, 90_000);

it('rejects invalid app calls before dispatch', () => {
  expect(companionAssetArgumentsSchema.safeParse({ action: 'call', name: '', arguments: {} }).success).toBe(false);
});

it('lets a companion use scoped duplicate cleanup, semantic discovery and confirmed sync through MCP', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'wlb-companion-asset-upgrade-'));
  let rankedAssetId = '';
  let serverFingerprint = 'configured-server';
  const report = { libraryDirectory: 'remote', newLocal: 1, newRemote: 0, uploads: 1, downloads: 0, conflicts: 0,
    remoteDeletes: 0, localRecycles: 0, capabilities: { auth: 'none' as const, supportsContentTransfer: true,
      supportsDepthInfinity: false, supportsEtagIfMatch: false, supportsMove: true, supportsLock: false } };
  const request = vi.fn<Parameters<typeof createAssetManagerAutomation>[0]['request']>(async input => {
    if (input.type === 'embedding.search.request') return { ok: true, type: 'embedding.search',
      phase: 'ready', done: 2, total: 2, failedCount: 0, assetIds: [rankedAssetId],
      scores: [{ assetId: rankedAssetId, score: 0.93 }] };
    if (input.type === 'sync.preview.request') return { ok: true, type: 'sync.previewed', report };
    if (input.type === 'sync.run.request') return { ok: true, type: 'sync.completed', report, conflicts: [] };
    throw new Error('Unexpected desktop request');
  });
  const confirmSync = vi.fn()
    .mockResolvedValueOnce(false)
    .mockImplementationOnce(async () => { serverFingerprint = 'changed-during-confirmation'; return true; })
    .mockResolvedValueOnce(true);
  const fixture = await createCompanionAssetApp(root, undefined, createAssetManagerAutomation({
    request, confirmSync, readEmbeddingSelection: () => 'embeddinggemma-2-compact',
    readSyncBinding: () => ({ serverId: 'office-storage', directoryName: 'remote', serverFingerprint }),
  }));
  const scope = { companionId: 'alice', companionName: 'Alice', conversationId: 'chat', topicId: 'organize' };
  const signal = AbortSignal.timeout(60_000);
  try {
    const { libraryId } = fixture.libraries.createLibrary({ displayName: 'Companion Upgrade', selectedParentPath: root });
    const [keep, extra] = await Promise.all(['keep.md', 'second.md'].map(async name => {
      const sourcePath = path.join(root, name);
      await writeFile(sourcePath, 'Same bytes');
      return sourcePath;
    })).then(paths => paths.map(sourcePath => {
      const result = fixture.libraries.prepareOrExecuteImport({ libraryId, sourceKind: 'files', sourcePaths: [sourcePath] });
      if ('importId' in result) return fixture.libraries.resolveImport({ importId: result.importId,
        suspectedDuplicate: 'create-copy', nameConflict: 'keep-both' }).assets[0]!;
      if ('assets' in result) return result.assets[0]!;
      throw new Error('Unexpected import plan');
    }));
    rankedAssetId = keep!.assetId;
    await fixture.app.connect(scope, signal);
    const call = (name: string, args: Record<string, unknown> = {}) =>
      fixture.app.execute(scope, { action: 'call', name: 'worldlinebox_' + name, arguments: { libraryId, ...args } }, signal);
    const discovered = await fixture.app.execute(scope, { action: 'tools', query: 'semantic search', offset: 0, limit: 10 }, signal);
    expect(discovered).toMatchObject({ tools: [{ name: 'worldlinebox_asset_semantic_search' }] });
    expect(await call('asset_semantic_search', { query: 'similar Markdown' })).toMatchObject({ structuredContent: { result: {
      phase: 'ready', items: [{ assetId: keep!.assetId, score: 0.93 }],
    } } });
    const scanned = await call('folder_find_duplicates', { folderId: null }) as {
      structuredContent: { result: { groups: Array<{ sha256: string }> } };
    };
    const groups = scanned.structuredContent.result.groups;
    expect(groups).toHaveLength(1);
    const proof = { sha256: groups[0]!.sha256, keepAssetId: keep!.assetId, assetIds: [extra!.assetId] };
    expect(await call('asset_trash', { assetIds: [keep!.assetId, extra!.assetId], duplicateGroups: [proof] }))
      .toMatchObject({ isError: true });
    expect(await call('asset_trash', { assetIds: [extra!.assetId], duplicateGroups: [proof] }))
      .toMatchObject({ structuredContent: { result: { trashedCount: 1 } } });
    expect(fixture.libraries.listTrash(libraryId).map(asset => asset.assetId)).toEqual([extra!.assetId]);
    expect(await readFile(fixture.libraries.resolveAssetPath(libraryId, keep!.assetId), 'utf8')).toBe('Same bytes');

    expect(await call('sync_preview_bound')).toMatchObject({ structuredContent: { result: { uploads: 1 } } });
    expect(await call('sync_run_bound')).toMatchObject({ isError: true });
    expect(await call('sync_run_bound')).toMatchObject({ isError: true });
    expect(request.mock.calls.filter(([input]) => input.type === 'sync.run.request')).toHaveLength(0);
    expect(await call('sync_run_bound')).toMatchObject({ structuredContent: { result: { uploads: 1 } } });
    expect(request.mock.calls.filter(([input]) => input.type === 'sync.run.request'))
      .toEqual([[{ type: 'sync.run.request', libraryId, serverId: 'office-storage', directoryName: 'remote' }]]);
  } finally { await fixture.close(); }
}, 90_000);

it('discovers desktop tools and executes only approved scripts through the companion MCP credential', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'wlb-companion-desktop-'));
  const approvals = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const fixture = await createCompanionAssetApp(root, { request: approvals });
  const scope = { companionId: 'alice', companionName: 'Alice', conversationId: 'chat', topicId: 'desktop' };
  const signal = AbortSignal.timeout(45_000);
  try {
    const library = fixture.libraries.createLibrary({ displayName: 'Companion Desktop', selectedParentPath: root });
    fixture.setDesktopState({ ...emptyDesktopUserState(), hasOpenLibrary: true, view: 'all-assets',
      libraryId: library.libraryId, libraryName: library.displayName, selectedAssetIds: ['selected-fixture-id'] });
    await fixture.app.connect(scope, signal);
    const described = await fixture.app.execute(scope, { action: 'describe',
      names: ['worldlinebox_desktop_selection_get', 'worldlinebox_script_run'] }, signal);
    expect(JSON.stringify(described)).toContain('inputSchema');
    const selection = await fixture.app.execute(scope, { action: 'call',
      name: 'worldlinebox_desktop_selection_get', arguments: {} }, signal);
    expect(selection).toMatchObject({ structuredContent: { ok: true, result: { selectedAssetIds: ['selected-fixture-id'] } } });
    const run = () => fixture.app.execute(scope, { action: 'call', name: 'worldlinebox_script_run',
      arguments: { libraryId: library.libraryId, source: 'return (await worldlinebox.desktop.getState()).libraryName;' } }, signal);
    expect(await run()).toMatchObject({ isError: true, structuredContent: { code: 'MCP_SCRIPT_APPROVAL_DENIED' } });
    expect(await run()).toMatchObject({ structuredContent: { ok: true, value: library.displayName } });
    expect(approvals).toHaveBeenCalledTimes(2);
  } finally {
    await fixture.close();
  }
});
