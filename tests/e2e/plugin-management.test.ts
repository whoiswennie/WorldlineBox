import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { _electron as electron, expect, test } from '@playwright/test';

import { chooseStandardOption, electronLaunchEnv, openAppSettingsDialog, openPluginAdvancedInstallDialog, openPluginSettingsTab, resolveElectronExecutablePath } from './electron-test-helpers';
import manifestFixture from '../fixtures/plugin-manifests/palette-tools.worldlinebox-plugin.json';

test.describe.configure({ timeout: 120_000 });

function writeCompatiblePlugin(directory: string): void {
  const manifest = {
    ...manifestFixture,
    engines: { worldlinebox: '>=0.1.0 <1.0.0', pluginApi: 1 },
  };
  mkdirSync(path.join(directory, 'dist', 'ui'), { recursive: true });
  writeFileSync(path.join(directory, 'worldlinebox-plugin.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(path.join(directory, 'dist', 'main.js'), 'export async function setup() {}\n');
  writeFileSync(path.join(directory, 'dist', 'ui', 'index.html'), '<main>plugin</main>\n');
  writeFileSync(path.join(directory, 'README.md'), '# Palette Tools\n');
  writeFileSync(path.join(directory, 'LICENSE'), 'MIT\n');
}

test('installs a library plugin through the settings bridge, then trusts and Safe-Mode toggles it', async () => {
  const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'worldlinebox-plugin-management-e2e-'));
  const libraryName = '插件管理验收';
  const packageDirectory = path.join(temporaryRoot, 'palette-tools');
  writeCompatiblePlugin(packageDirectory);
  const executablePath = resolveElectronExecutablePath();
  const applicationDirectory = process.env.WORLDLINEBOX_E2E_APP_DIRECTORY ?? process.cwd();
  const application = await electron.launch({
    args: [applicationDirectory],
    cwd: applicationDirectory,
    executablePath,
    env: electronLaunchEnv({
      WORLDLINEBOX_E2E: '1',
      WORLDLINEBOX_E2E_USER_DATA_PATH: path.join(temporaryRoot, 'user-data'),
      WORLDLINEBOX_E2E_CREATE_PARENT_PATH: temporaryRoot,
      WORLDLINEBOX_E2E_PLUGIN_PACKAGE: packageDirectory,
    }),
  });

  try {
    const window = await application.firstWindow();
    await window.locator('[data-application-module="assets"]').click();
    await window.getByRole('button', { name: '创建资源库' }).click();
    await window.getByRole('textbox', { name: '名称' }).fill(libraryName);
    await window.getByRole('button', { name: '创建', exact: true }).click();

    const dialog = await openAppSettingsDialog(application, window);
    await openPluginSettingsTab(dialog);
    await expect(dialog.getByText('暂未安装插件。', { exact: true }).first()).toBeVisible();
    const globalAutoUpdate = dialog.getByRole('checkbox', { name: '自动更新' });
    await expect(globalAutoUpdate).toBeVisible();
    await expect(globalAutoUpdate).not.toBeChecked();
    const installDialog = await openPluginAdvancedInstallDialog(window, dialog);
    await expect(installDialog.getByRole('button', { name: '安装 ZIP' })).toBeVisible();
    await expect(installDialog.getByRole('button', { name: '安装文件夹' })).toBeVisible();
    await expect(installDialog.getByRole('button', { name: '从 GitHub 安装' })).toBeVisible();
    await installDialog.getByRole('button', { name: '从 GitHub 安装' }).click();
    const githubDialog = window.getByRole('dialog', { name: '从 GitHub 安装' });
    await githubDialog.getByRole('textbox', { name: 'GitHub 仓库或 Release 链接' }).fill('not-a-github-repository');
    await githubDialog.getByRole('button', { name: '开始安装' }).click();
    await expect(githubDialog.getByText('请输入有效的 GitHub HTTPS 仓库地址、owner/repository 或 Release 链接。', { exact: true })).toBeVisible();
    await githubDialog.getByRole('button', { name: '返回' }).click();
    await chooseStandardOption(installDialog.getByLabel('安装范围'), 'library');
    await installDialog.getByRole('button', { name: '安装文件夹' }).click();

    const libraryCard = dialog.locator('.plugin-settings-scope-card').filter({ hasText: '资源库插件' });

    await expect(libraryCard.locator('.plugin-settings-package-name').filter({ hasText: 'Palette Tools' })).toBeVisible();
    await expect(libraryCard.getByRole('checkbox', { name: '自动更新' })).toHaveCount(0);
    await expect(libraryCard.getByRole('button', { name: '打开插件目录' })).toBeVisible();
    await expect(libraryCard.getByRole('button', { name: '信任', exact: true })).toHaveCount(0);
    await expect(libraryCard.getByRole('button', { name: '不信任', exact: true })).toHaveCount(0);

    const enableToggle = libraryCard.getByRole('checkbox', { name: '启用插件' });
    await expect(enableToggle).not.toBeChecked();
    await expect(enableToggle).toBeEnabled();
    const enableRow = libraryCard.locator('label.plugin-settings-enable-toggle');
    const consent = window.locator('[data-dialog-id="local-confirmation-dialog"]');
    await enableRow.click({ force: true });
    await expect(consent).toContainText('Palette Tools');
    await consent.getByRole('button', { name: '取消', exact: true }).click();
    await expect(enableToggle).not.toBeChecked();
    await enableRow.click({ force: true });
    await expect(consent).toContainText('读取素材列表与基础信息');
    await consent.getByRole('button', { name: '确认', exact: true }).click();
    await expect(enableToggle).toBeChecked();
    await expect(enableToggle).toBeEnabled();
    await enableRow.click({ force: true });
    await expect(enableToggle).not.toBeChecked();
    await expect(enableToggle).toBeEnabled();
    await enableRow.click({ force: true });
    await expect(enableToggle).toBeChecked();

    const diagnostics = libraryCard.locator('[data-plugin-diagnostics]');
    await diagnostics.locator('summary').click();
    await expect(diagnostics.getByText('正在运行', { exact: true })).toBeVisible();
    await expect(diagnostics.getByText(/读取素材列表与基础信息/u)).toBeVisible();
    await expect(diagnostics.getByText('有效注册项', { exact: true })).toBeVisible();

    const safeModeRow = dialog.locator('.plugin-settings-safe-mode');
    await safeModeRow.click();
    // Restricted (palette) plugins stay resolvable under Safe Mode; toggle stays on.
    await expect(enableToggle).toBeChecked();
    await expect(dialog.getByText('已被安全模式停用（无限制模式）', { exact: true })).toHaveCount(0);
    await safeModeRow.click();
    await expect(enableToggle).toBeChecked();
    await expect(libraryCard.getByRole('button', { name: '重新加载插件' })).toBeVisible();
    await expect(libraryCard.getByRole('button', { name: '卸载' })).toBeVisible();
  } finally {
    await application.close();
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});
