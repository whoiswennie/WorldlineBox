import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createBotNativeHost } from '../fixtures/bot-native-host';

const program = process.env.WORLDLINEBOX_BOT_DSH_PROGRAM;
it.runIf(!!program)('removes the retired bundled plugin on the next start of an existing native profile', async () => {
  const native = await createBotNativeHost(program!);
  const name = '@worldlinebox/dsh-cabin-world';
  try {
    const plugin = path.join(native.root, 'retired-plugin');
    await mkdir(plugin);
    await writeFile(path.join(plugin, 'package.json'), JSON.stringify({ name, version: '1.2.0', type: 'module', main: 'index.js',
      dsh: { bundle: { patch: './cordis.patch.yml' } } }));
    await writeFile(path.join(plugin, 'index.js'), 'export default () => {};');
    await writeFile(path.join(plugin, 'cordis.patch.yml'), "- insert:\n    - id: worldlinebox-cabin-world\n      name: '@worldlinebox/dsh-cabin-world'\n");
    const first = await native.instances.ensureHost(native.instance.id);
    await first.request('/plugins', { action: 'add', spec: 'file:' + plugin.replaceAll('\\', '/') }, undefined, 120000);
    const manifest = async () => JSON.parse(await readFile(path.join(native.instance.homePath, 'profiles/web/package.json'), 'utf8'));
    expect((await manifest()).dependencies).toHaveProperty(name);
    await native.instances.stop(native.instance.id);
    const next = await native.instances.ensureHost(native.instance.id);
    const installed = await next.request<Array<{ name: string }>>('/plugins', { action: 'list' });
    expect((await manifest()).dependencies).not.toHaveProperty(name);
    expect(installed.map(item => item.name)).not.toContain(name);
    expect(installed.map(item => item.name)).toContain('@worldlinebox/dsh-bridge');
  } finally { await native.close(); }
}, 240000);
