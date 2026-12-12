import { build } from 'vite';
import { spawn, execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { copyFile, mkdir, mkdtemp, readFile, writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { promisify } from 'node:util';
import { removeAcceptanceRoot } from './bot-acceptance-cleanup-lib.mjs';

if (process.argv.includes('--protocol') && process.argv.includes('--real')) throw new Error('Choose one acceptance mode.');
const protocolMode = process.argv.includes('--protocol') || process.env.WORLDLINEBOX_BOT_PROTOCOL_ACCEPTANCE === '1';
const memoryOnly = process.argv.includes('--memory-only');
const personaOnly = process.argv.includes('--persona-only');
const specialistOnly = process.argv.includes('--specialist-only');
const handoffOnly = process.argv.includes('--handoff-only');
const werewolfOnly = process.argv.includes('--werewolf-only');
const hostedGameOnly = process.argv.includes('--hosted-game-only');
const briefingOnly = process.argv.includes('--briefing-only');
const networkOnly = process.argv.includes('--network-only');
if ([protocolMode, memoryOnly, personaOnly, specialistOnly, handoffOnly, werewolfOnly, hostedGameOnly, briefingOnly, networkOnly].filter(Boolean).length > 1 && (personaOnly || specialistOnly || handoffOnly || werewolfOnly || hostedGameOnly || briefingOnly || networkOnly))
  throw new Error('Choose one real companion acceptance scenario.');
if (!protocolMode && !process.argv.includes('--real') && process.env.WORLDLINEBOX_BOT_REAL_ACCEPTANCE !== '1') throw new Error('Pass --protocol or --real, or set the matching WORLDLINEBOX_BOT_*_ACCEPTANCE=1 flag.');
const project = process.cwd(), require = createRequire(import.meta.url);
const source = process.env.WORLDLINEBOX_REAL_CHAT_CONFIG_ROOT ?? path.join(process.env.APPDATA, 'WorldlineBox');
const catalog = JSON.parse(await readFile(path.join(source, 'dsh/runtimes.json'), 'utf8'));
const runtime = catalog.filter(value => value.adapter === 'node-cli-web-v1').sort((a,b) => b.version.localeCompare(a.version, undefined, { numeric: true }))[0];
if (!runtime) throw new Error('Official installed DSH Node runtime required.');
const program = process.env.WORLDLINEBOX_BOT_DSH_PROGRAM ? path.resolve(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM) : path.join(source, 'dsh/runtimes', runtime.id, 'program');
const root = await mkdtemp(path.join(os.tmpdir(), 'worldlinebox-bot-real-'));
const ownedRoots = new Set([root]), profile = path.join(root, 'electron-profile'); await mkdir(profile);
await writeFile(path.join(root, '.worldlinebox-acceptance.json'), JSON.stringify({ kind: 'acceptance-runner', ownerPid: process.pid }));
const suite = protocolMode ? 'protocol-acceptance' : werewolfOnly ? 'real-werewolf-acceptance' : handoffOnly ? 'real-handoff-acceptance' : personaOnly ? 'real-persona-acceptance' : specialistOnly ? 'real-specialist-acceptance' : memoryOnly ? 'real-memory-acceptance' : 'real-acceptance';
const output = path.resolve('artifacts/superagent-bot-development', hostedGameOnly
  ? path.join('real-hosted-game-acceptance', new Date().toISOString().replaceAll(':', '-') + '-' + path.basename(root).slice(-6))
  : networkOnly ? 'real-network-acceptance' : briefingOnly ? 'real-private-briefing' : suite);
await mkdir(output, { recursive: true });
if (hostedGameOnly) process.stdout.write(JSON.stringify({ kind: 'bot-real-output', directory: path.relative(project, output) }) + '\n');
const bundle = path.join(output, 'main-' + path.basename(root) + '.cjs');
let result, child, timer, terminating = Promise.resolve(); const errorNames = new Set();
try {
if (!protocolMode) {
  const localState = JSON.parse(await readFile(path.join(source, 'Local State'), 'utf8'));
  if (localState.os_crypt) await writeFile(path.join(profile, 'Local State'), JSON.stringify({ os_crypt: localState.os_crypt }));
}
await build({ configFile: false, logLevel: 'warn', build: { ssr: 'tests/fixtures/bot-real-acceptance.ts', target: 'node24', outDir: output, emptyOutDir: false,
  rollupOptions: { external: ['electron','better-sqlite3','koffi','sharp','libarchive-wasm','7zip-bin'], output: { format: 'cjs', entryFileNames: path.basename(bundle) } } } });
const env = { ...process.env, WORLDLINEBOX_BOT_REAL_ROOT: root, WORLDLINEBOX_BOT_REAL_PROJECT: project,
  WORLDLINEBOX_REAL_CHAT_CONFIG_ROOT: source, WORLDLINEBOX_BOT_DSH_PROGRAM: program,
  WORLDLINEBOX_BOT_PROTOCOL_ACCEPTANCE: protocolMode ? '1' : '0', WORLDLINEBOX_BOT_REAL_ACCEPTANCE: protocolMode ? '0' : '1',
  WORLDLINEBOX_BOT_MEMORY_ONLY: memoryOnly ? '1' : '0', WORLDLINEBOX_BOT_PERSONA_ONLY: personaOnly ? '1' : '0',
  WORLDLINEBOX_BOT_SPECIALIST_ONLY: specialistOnly ? '1' : '0', WORLDLINEBOX_BOT_HANDOFF_ONLY: handoffOnly ? '1' : '0',
  WORLDLINEBOX_BOT_WEREWOLF_ONLY: werewolfOnly ? '1' : '0', WORLDLINEBOX_BOT_BRIEFING_ONLY: briefingOnly ? '1' : '0',
  WORLDLINEBOX_BOT_HOSTED_GAME_ONLY: hostedGameOnly ? '1' : '0',
  WORLDLINEBOX_BOT_NETWORK_ONLY: networkOnly ? '1' : '0' }; delete env.ELECTRON_RUN_AS_NODE;
child = spawn(require('electron'), [bundle], { cwd: project, env, windowsHide: true, stdio: ['ignore','ignore','pipe','ipc'] });
child.stderr.on('data', chunk => { for (const value of chunk.toString().match(/\b[A-Za-z]+Error\b/g) ?? []) errorNames.add(value); });
child.on('message', value => { if (value?.kind === 'bot-real-progress') process.stdout.write(JSON.stringify(value) + '\n');
  if (value?.kind === 'bot-real-owned-root' && typeof value.root === 'string') ownedRoots.add(value.root);
  if (value?.kind === 'bot-real-result') result = value; });
timer = setTimeout(() => {
  if (child.exitCode !== null || !child.pid) return;
  if (hostedGameOnly) result = { kind: 'bot-real-result', passed: false, failedStage: 'hosted-game-watchdog' };
  terminating = process.platform === 'win32'
    ? promisify(execFile)('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }).catch(() => undefined)
    : Promise.resolve(child.kill('SIGKILL'));
}, hostedGameOnly ? 45 * 60_000 : 900000); timer.unref();
const exitCode = await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', code => resolve(code)); }); clearTimeout(timer);
if (!result) result = { kind: 'bot-real-result', passed: false, failedStage: 'process-exited', exitCode, errorNames: hostedGameOnly ? [] : [...errorNames] };
} catch (error) {
  result ??= { kind: 'bot-real-result', passed: false, failedStage: 'runner', errorNames: [error instanceof Error ? error.name : 'Error'] };
} finally {
  if (timer) clearTimeout(timer); await terminating;
  result ??= { kind: 'bot-real-result', passed: false, failedStage: 'runner-interrupted' };
  if (hostedGameOnly) {
    try {
      await copyFile(path.join(root, 'hosted-audit.json'), path.join(output, 'audit.json'));
      result.audit = 'audit.json';
    } catch {
      result.passed = false;
      result.failedStage ??= 'hosted-game-audit';
      result.audit = null;
    }
  }
  const retained = []; let removedRoots = 0;
  for (const target of ownedRoots) try { await removeAcceptanceRoot(target, process.pid); removedRoots++; }
  catch (error) { retained.push({ name: path.basename(target), reason: !hostedGameOnly && error instanceof Error ? error.message : 'Cleanup could not verify process termination.' }); }
  try { await unlink(bundle); } catch (error) { if (error.code !== 'ENOENT') retained.push({ name: path.basename(bundle), reason: error.code ?? 'BUNDLE_CLEANUP_FAILED' }); }
  if (hostedGameOnly && retained.length) { result.passed = false; result.failedStage ??= 'cleanup'; }
  result.cleanup = { removedRoots, retained };
}
await writeFile(path.join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n');
process.stdout.write(JSON.stringify(result) + '\n'); process.exitCode = result.passed ? 0 : 1;
