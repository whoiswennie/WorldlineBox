import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { _electron as electron, expect, test } from '@playwright/test';

import { chooseStandardOption, resolveElectronExecutablePath } from './electron-test-helpers';
import { DEFAULT_AUTOMATION_RATING_SCRIPT } from '../../src/renderer/script-sandbox-preview-default';

test.describe.configure({ timeout: 120_000 });

test('reopens a saved script from the recent scripts list', async () => {
  const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'worldlinebox-automation-recent-e2e-'));
  const sourceRoot = path.join(temporaryRoot, 'sources');
  const matchingSource = path.join(sourceRoot, 'Ser-reference.png');
  const savedScript = path.join(temporaryRoot, 'rating.worldlinebox.ts');
  const libraryName = '自动化最近脚本验收';
  mkdirSync(sourceRoot);
  writeFileSync(matchingSource, 'matching asset');

  const executablePath = resolveElectronExecutablePath();
  const applicationDirectory = process.env.WORLDLINEBOX_E2E_APP_DIRECTORY ?? process.cwd();
  const application = await electron.launch({
    args: [applicationDirectory],
    cwd: applicationDirectory,
    executablePath,
    env: {
      ...process.env,
      WORLDLINEBOX_E2E: '1',
      WORLDLINEBOX_E2E_AUTOMATION_CONFIRM: '1',
      WORLDLINEBOX_E2E_USER_DATA_PATH: path.join(temporaryRoot, 'user-data'),
      WORLDLINEBOX_E2E_CREATE_PARENT_PATH: temporaryRoot,
      WORLDLINEBOX_E2E_OPEN_LIBRARY_PATH: path.join(temporaryRoot, libraryName),
      WORLDLINEBOX_E2E_IMPORT_FILES: matchingSource,
      WORLDLINEBOX_E2E_SAVE_AUTOMATION_SCRIPT: savedScript,
    },
  });

  try {
    const window = await application.firstWindow();
    await window.locator('[data-application-module="assets"]').click();
    await window.getByRole('button', { name: '创建资源库' }).click();
    await window.getByRole('textbox', { name: '名称' }).fill(libraryName);
    await window.getByRole('button', { name: '创建', exact: true }).click();
    await window.getByRole('button', { name: '导入文件', exact: true }).first().click();
    await expect(window.getByText('导入完成：新增 1 项。', { exact: true })).toBeVisible();

    await window.getByRole('button', { name: '更多工具' }).click();
    await window.getByRole('menuitem', { name: '脚本窗口' }).click();
    const dialog = window.getByRole('dialog', { name: '脚本', exact: true });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('textbox', { name: '脚本代码', exact: true }).fill(DEFAULT_AUTOMATION_RATING_SCRIPT);
    await dialog.getByRole('button', { name: '保存', exact: true }).click();
    await expect(dialog.locator('.script-dialog-file-name')).toHaveText('rating.worldlinebox.ts');
    await expect(dialog.getByLabel('最近脚本')).toBeVisible();
    expect(readFileSync(savedScript, 'utf8')).toContain('worldlinebox.assets.setRating');

    await dialog.getByRole('textbox', { name: '脚本代码', exact: true }).fill('return { changed: true };');
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(dialog).toBeHidden();

    await window.getByRole('button', { name: '更多工具' }).click();
    await window.getByRole('menuitem', { name: '脚本窗口' }).click();
    await expect(dialog).toBeVisible();
    await chooseStandardOption(dialog.getByLabel('最近脚本'), { label: 'rating.worldlinebox.ts' });
    await expect(dialog.getByRole('textbox', { name: '脚本代码', exact: true })).toHaveValue(/worldlinebox\.assets\.setRating/);
    await expect(dialog.locator('.script-dialog-file-name')).toHaveText('rating.worldlinebox.ts');
    await expect(dialog).not.toContainText(temporaryRoot);
  } finally {
    await application.close();
    rmSync(temporaryRoot, { force: true, recursive: true });
  }
});
