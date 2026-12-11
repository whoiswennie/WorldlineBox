import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { _electron as electron, expect, test } from '@playwright/test';

import {
  assetCard, chooseStandardOption, electronLaunchEnv, importFilesThroughBridge,
  openAppSettingsDialog, openPluginAdvancedInstallDialog, openPluginSettingsTab,
  resolveElectronLaunchOptions, waitForLibraryLoadingToFinish,
} from './electron-test-helpers';

// eslint-disable-next-line no-empty-pattern
test('plays and filters a sprite sheet, and opens installed plugin views with storage and an unsaved guard', async ({}, info) => {
  test.setTimeout(150_000);
  const root = info.outputPath('fixture');
  const plugin = path.join(root, 'format-probe');
  const pluginUi = path.join(plugin, 'ui');
  mkdirSync(pluginUi, { recursive: true });
  writeFileSync(path.join(plugin, 'README.md'), '# Format Probe\n');
  writeFileSync(path.join(plugin, 'LICENSE'), 'MIT\n');

  const spritePath = path.join(root, 'walk.png');
  const canvas = createCanvas(64, 32);
  const graphics = canvas.getContext('2d');
  graphics.fillStyle = '#e54a4a';
  graphics.fillRect(5, 6, 22, 20);
  graphics.fillStyle = '#398fe1';
  graphics.fillRect(37, 6, 22, 20);
  writeFileSync(spritePath, canvas.toBuffer('image/png'));
  const customAsset = path.join(root, 'sample.panel');
  writeFileSync(customAsset, 'format view fixture\n');

  writeFileSync(path.join(plugin, 'worldlinebox-plugin.json'), JSON.stringify({
    manifestVersion: 1,
    id: 'com.example.format-probe',
    version: '1.0.0',
    name: 'Format Probe',
    description: 'Exercises format view contributions.',
    author: 'WorldlineBox',
    license: 'MIT',
    engines: { worldlinebox: '>=0.1.0 <1.0.0', pluginApi: 1 },
    runtime: { mode: 'restricted', entry: 'main.js' },
    permissions: ['ui.workspace', 'ui.inspector', 'asset.read', 'content.read', 'preview.provider', 'storage.read', 'storage.write'],
    contributes: {
      views: [
        { id: 'panel-viewer', title: 'Panel Viewer', location: 'format-viewer', entry: 'ui/viewer.html', extensions: ['.panel'] },
        { id: 'panel-hover', title: 'Panel Hover', location: 'hover-preview', entry: 'ui/hover.html', extensions: ['.panel'] },
        { id: 'panel-inspector', title: 'Panel Inspector', location: 'inspector', entry: 'ui/inspector.html', extensions: ['.panel'] },
      ],
      formatFilters: [{ id: 'panel-filter', label: 'Panel files', extensions: ['.panel'] }],
    },
  }));
  writeFileSync(path.join(plugin, 'main.js'), 'async function setup() {}\nasync function dispose() {}\n');
  writeFileSync(path.join(pluginUi, 'hover.html'), '<p>Panel hover content</p><script src="./ready.js"></script>');
  writeFileSync(path.join(pluginUi, 'inspector.html'), '<p>Panel inspector content</p><script src="./ready.js"></script>');
  writeFileSync(path.join(pluginUi, 'ready.js'), `
    window.addEventListener('message', ({ data }) => {
      if (data.type === 'plugin-ui.view-mounted') {
        parent.postMessage({
          type: 'plugin-ui.ready', contributionId: data.contributionId, instanceId: data.instanceId,
        }, '*');
      }
    }, { once: true });
  `);
  writeFileSync(path.join(pluginUi, 'viewer.html'),
    '<button id="edit" disabled>Edit panel</button><output id="status"></output><script src="./viewer.js"></script><script src="./ready.js"></script>');
  writeFileSync(path.join(pluginUi, 'viewer.js'), `
    const status = document.getElementById('status');
    const edit = document.getElementById('edit');
    const send = (payload) => parent.postMessage(payload, '*');
    window.addEventListener('message', ({ data }) => {
      if (data.type === 'plugin-ui.view-mounted') edit.disabled = false;
      if (data.type === 'plugin-ui.storage.result' && data.requestId === 'write-panel' && data.ok) {
        send({ type: 'plugin-ui.document.read', requestId: 'read-panel', documentId: 'fixture' });
      }
      if (data.type === 'plugin-ui.storage.result') {
        if (!data.ok) status.textContent = data.errorCode;
        else if (data.requestId === 'read-panel') status.textContent = data.value?.text;
      }
    });
    edit.onclick = () => {
      send({ type: 'plugin-ui.document.write', requestId: 'write-panel', documentId: 'fixture', value: { text: 'Stored panel' } });
      send({ type: 'plugin-ui.dirty-state', dirty: true, label: 'Edited panel' });
    };
  `);

  const app = await electron.launch({
    ...resolveElectronLaunchOptions(),
    env: electronLaunchEnv({
      WORLDLINEBOX_E2E: '1',
      WORLDLINEBOX_E2E_USER_DATA_PATH: path.join(root, 'user-data'),
      WORLDLINEBOX_E2E_CREATE_PARENT_PATH: root,
      WORLDLINEBOX_E2E_IMPORT_FILES: [spritePath, customAsset].join(path.delimiter),
      WORLDLINEBOX_E2E_PLUGIN_PACKAGE: plugin,
    }),
  });
  try {
    const page = await app.firstWindow();
    await page.locator('[data-application-module="assets"]').click();
    await page.getByRole('button', { name: '创建资源库', exact: true }).click();
    await page.getByRole('textbox', { name: '名称' }).fill('Preview tests');
    await page.getByRole('button', { name: '创建', exact: true }).click();
    await waitForLibraryLoadingToFinish(page);
    await importFilesThroughBridge(page);

    const sprite = assetCard(page, 'walk.png');
    await sprite.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '设为精灵图', exact: true }).click();
    await sprite.click();
    const spriteSetting = page.getByRole('switch', { name: '精灵图', exact: true });
    await expect(spriteSetting).toBeChecked();
    await expect(page.getByRole('spinbutton', { name: '帧数', exact: true })).toHaveValue('2');
    await sprite.dblclick();
    await page.getByRole('button', { name: '原图', exact: true }).click();
    await expect(page.locator('.sprite-viewer-sheet-image')).toBeVisible();
    await page.getByRole('button', { name: '动图', exact: true }).click();
    await expect(page.locator('canvas.preview-video')).toBeVisible();
    await page.getByRole('button', { name: '下一帧', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(sprite).toBeVisible();
    await page.getByRole('button', { name: '格式', exact: true }).click();
    const spriteFilter = page.getByRole('button', { name: '精灵图', exact: true });
    await spriteFilter.click();
    await expect(assetCard(page, 'sample.panel')).toHaveCount(0);
    await expect(sprite).toBeVisible();
    await page.getByRole('button', { name: '格式', exact: true }).click();
    await spriteFilter.click();
    await page.keyboard.press('Escape');

    const settings = await openAppSettingsDialog(app, page);
    await openPluginSettingsTab(settings);
    const install = await openPluginAdvancedInstallDialog(page, settings);
    await chooseStandardOption(install.getByLabel('安装范围'), 'library');
    await install.getByRole('button', { name: '安装文件夹' }).click();
    const card = settings.locator('.plugin-settings-scope-card').filter({ hasText: '资源库插件' });
    await expect(card.locator('.plugin-settings-package-name').filter({ hasText: 'Format Probe' })).toBeVisible();
    const enable = card.getByRole('checkbox', { name: '启用插件' });
    await expect(enable).toBeEnabled();
    await enable.press('Space');
    await page.locator('[data-dialog-id="local-confirmation-dialog"]').getByRole('button', { name: '确认', exact: true }).click();
    await expect(enable).toBeChecked();
    await settings.getByRole('button', { name: '关闭', exact: true }).click();
    await page.getByRole('button', { name: '新建标签页', exact: true }).click();

    const panel = assetCard(page, 'sample.panel');
    await page.getByRole('button', { name: '格式', exact: true }).click();
    const pluginFilter = page.getByRole('button', { name: 'Panel files', exact: true });
    await pluginFilter.click();
    await expect(sprite).toHaveCount(0);
    await expect(panel).toBeVisible();
    await page.getByRole('button', { name: '格式', exact: true }).click();
    await pluginFilter.click();
    await page.keyboard.press('Escape');
    await panel.click();
    await expect(page.frameLocator('iframe.plugin-inspector-view-frame').getByText('Panel inspector content')).toBeVisible();
    await panel.hover();
    await expect(page.frameLocator('iframe.plugin-hover-preview-frame').getByText('Panel hover content')).toBeVisible();
    await panel.dblclick();
    const viewer = page.frameLocator('iframe.plugin-format-viewer-frame');
    await viewer.getByRole('button', { name: 'Edit panel' }).click();
    await expect(viewer.locator('#status')).toHaveText('Stored panel');
    const browseTab = page.getByRole('tab', { name: '所有资产', exact: true });
    await browseTab.click();
    const unsaved = page.getByRole('dialog', { name: '未保存的内容' });
    await expect(unsaved).toBeVisible();
    await unsaved.getByRole('button', { name: '不保存', exact: true }).click();
    await expect(browseTab).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('tab', { name: /sample\.panel/u }).click();
    await expect(viewer.locator('#status')).toHaveText('Stored panel');
  } finally {
    await app.close();
  }
});
