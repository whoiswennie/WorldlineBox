import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

function fixture(onTestFinished: (callback: () => void) => void) {
  const temp = realpathSync(tmpdir());
  const root = mkdtempSync(path.join(temp, 'worldlinebox-clean-out-'));
  onTestFinished(() => {
    if (path.dirname(realpathSync(root)) !== temp || !path.basename(root).startsWith('worldlinebox-clean-out-')) {
      throw new Error('Unexpected cleanup fixture path');
    }
    rmSync(root, { recursive: true, force: true });
  });
  const script = path.join(root, 'scripts', 'clean-out.mjs');
  const out = path.join(root, 'out');
  const other = path.join(root, 'other');
  mkdirSync(path.dirname(script));
  copyFileSync(path.resolve('scripts/clean-out.mjs'), script);
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'worldlinebox' }));
  mkdirSync(path.join(other, 'out'), { recursive: true });
  writeFileSync(path.join(other, 'out', 'keep.txt'), 'keep');
  const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], {
    cwd: other, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', windowsHide: true,
  });
  return { run, out, other };
}

it('previews and removes only exports in the script checkout, regardless of working directory', ({ onTestFinished }) => {
  const { run, out, other } = fixture(onTestFinished);
  expect(run().status).toBe(0);
  mkdirSync(path.join(out, 'make', 'inno'), { recursive: true });
  writeFileSync(path.join(out, 'make', 'inno', 'installer.exe'), 'test');
  writeFileSync(path.join(out, '.partial'), 'test');
  const preview = run('--dry-run');
  expect(preview.status).toBe(0);
  expect(preview.stdout).toContain(path.join(out, 'make'));
  expect(run(other).status).not.toBe(0);
  expect(readdirSync(out).sort()).toEqual(['.partial', 'make']);
  expect(run().status).toBe(0);
  expect(readdirSync(out)).toEqual([]);
  expect(run().status).toBe(0);
  expect(readdirSync(path.join(other, 'out'))).toEqual(['keep.txt']);
});

it('rejects a redirected output directory', ({ onTestFinished }) => {
  const { run, out, other } = fixture(onTestFinished);
  symlinkSync(other, out, 'junction');
  expect(run().stderr).toContain('redirected output path');
  expect(readdirSync(path.join(other, 'out'))).toEqual(['keep.txt']);
});

it('validates every export before removing any of them', ({ onTestFinished }) => {
  const { run, out, other } = fixture(onTestFinished);
  mkdirSync(out);
  writeFileSync(path.join(out, 'a.exe'), 'test');
  symlinkSync(other, path.join(out, 'z'), 'junction');
  expect(run().stderr).toContain('redirected output path');
  expect(readdirSync(out).sort()).toEqual(['a.exe', 'z']);
  expect(readdirSync(path.join(other, 'out'))).toEqual(['keep.txt']);
});
