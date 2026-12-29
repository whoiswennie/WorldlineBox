import path from 'node:path';
import { expect, it, vi } from 'vitest';

const helperPath = '../../resources/dsh-bridge/workspace.js';
const { botProjectDirectory, prepareBotWorkspace, nameBotSession, attachBotWorkspace, botWorkspaceView } = await import(helperPath);
const root = path.resolve('fixture-companion-root');
function fixture(name: string, legacy = false) {
  const cwd = path.join(root, name), input = { cwd, workspaceTitle: '大肥鱼', workspaceParent: { path: root, title: '大肥鱼' }, sessionTitle: name };
  const header = Object.freeze({ cwd: legacy ? cwd : root }); let effective = header.cwd;
  const directory = { get: () => effective, set: vi.fn(async (_agent: unknown, target: string) => { effective = target; }) };
  const agent = { session: { header, snapshotEvents: () => [] as Array<{ type: string }> }, ctx: { get: () => directory } };
  const record = { id: name, cwd, agent };
  const title = { get: vi.fn(() => undefined as unknown), rename: vi.fn() };
  const workspace = { id: 'owned', defaultEnvironmentId: 'env', title: '用户名称', sessionIds: [name], attachSession: vi.fn(async () => undefined) };
  const ctx = { get: () => title, sessions: { flush: vi.fn(async () => undefined) }, workspaceRegistry: {
    create: vi.fn(async () => workspace), resolveBySession: vi.fn((): typeof workspace | undefined => undefined),
    findByMainDirectory: vi.fn(async (): Promise<typeof workspace[]> => []),
  } };
  return { input, record, ctx, workspace, directory, title, currentDirectory: () => effective };
}

it('groups distinct task Sessions under the companion project while retaining independent tool directories', async () => {
  const first = fixture('查询天气'), second = fixture('整理附件');
  for (const value of [first, second]) {
    expect(botProjectDirectory(value.input)).toBe(root);
    await prepareBotWorkspace(value.ctx, value.record, value.input);
    expect(value.title.rename).not.toHaveBeenCalled();
    await attachBotWorkspace(value.ctx, value.record, value.input);
    expect(value.currentDirectory()).toBe(value.input.cwd);
    expect(value.record.agent.session.header.cwd).toBe(root);
    expect(value.ctx.workspaceRegistry.create).toHaveBeenCalledWith(root, '大肥鱼');
    expect(value.workspace.attachSession).toHaveBeenCalledWith(value.record.id);
    expect(value.title.rename).toHaveBeenCalledWith(value.record.agent.session, value.input.sessionTitle);
  }
  expect(first.currentDirectory()).not.toBe(second.currentDirectory());
});

it.each(['working-directory/change', 'workspace-root/change'])('retains a restored %s transition and an explicit user Session title', async type => {
  const value = fixture('查询天气');
  await prepareBotWorkspace(value.ctx, value.record, value.input);
  nameBotSession(value.ctx, value.record, value.input);
  value.title.get.mockReturnValue({ source: { kind: 'user' }, title: '用户自定会话名' }); value.title.rename.mockClear();
  value.record.agent.session.snapshotEvents = () => [{ type }];
  await value.directory.set(value.record.agent, root); value.directory.set.mockClear();
  await prepareBotWorkspace(value.ctx, value.record, value.input);
  nameBotSession(value.ctx, value.record, value.input);
  expect(value.directory.set).not.toHaveBeenCalled();
  expect(value.title.rename).not.toHaveBeenCalled();
});

it('attaches ungrouped historic task headers to the project without rewriting execution history', async () => {
  const value = fixture('原有任务', true);
  await prepareBotWorkspace(value.ctx, value.record, value.input);
  await attachBotWorkspace(value.ctx, value.record, value.input);
  expect(value.record.agent.session.header.cwd).toBe(value.input.cwd);
  expect(value.directory.set).not.toHaveBeenCalled();
  expect(value.ctx.workspaceRegistry.create).toHaveBeenCalledWith(root, '大肥鱼');
  expect(value.title.rename).toHaveBeenCalledWith(value.record.agent.session, '原有任务');
});

it('preserves the owning workspace, custom name and edited multi-directory environment', async () => {
  const { ctx, input, record, workspace } = fixture('已归属');
  const resources = [{ kind: 'dir', path: '/changed' }, { kind: 'dir', path: '/second' }];
  ctx.workspaceRegistry.resolveBySession.mockReturnValue(workspace);
  expect(await attachBotWorkspace(ctx, record, input)).toBe(workspace);
  expect(ctx.workspaceRegistry.findByMainDirectory).not.toHaveBeenCalled();
  expect(botWorkspaceView({ ...ctx.workspaceRegistry, environments: {
    mainDirectory: (id: string) => id === 'env' ? '/changed' : undefined, get: () => ({ resources }),
  } }, record.id)).toMatchObject({ id: 'owned', title: '用户名称', path: '/changed', resources });
});

it('refuses to guess an owner when multiple workspaces share a main directory', async () => {
  const { ctx, input, record, workspace } = fixture('新任务');
  ctx.workspaceRegistry.findByMainDirectory.mockResolvedValue([workspace, { ...workspace, id: 'second' }]);
  await expect(attachBotWorkspace(ctx, record, input)).rejects.toThrow('多个 DSH 工作区');
  expect(workspace.attachSession).not.toHaveBeenCalled();
});

it('rejects unrelated project ownership and out-of-project task directories before registration', async () => {
  const value = fixture('查询天气');
  expect(() => botProjectDirectory({ ...value.input, cwd: path.resolve(root, '..', 'another-companion') })).toThrow('must contain');
  await expect(attachBotWorkspace(value.ctx, { ...value.record, agent: { ...value.record.agent, session: { header: { cwd: path.resolve('other-project') } } } }, value.input)).rejects.toThrow('ownership');
  expect(value.ctx.workspaceRegistry.create).not.toHaveBeenCalled();
});
