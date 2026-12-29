import { createHash } from 'node:crypto';
import { lstat, mkdir, open, opendir, readFile, readdir, realpath, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** The live engine has a separate home. A locked legacy database must never
 * decide whether a companion can receive a message in the new generation. */
export function openNativeMemoryGeneration(profileDirectory: string) {
  const root = path.resolve(profileDirectory, 'companion-bot-v2', 'vcp-memory-v5');
  return { root, retirement: retireLegacyDirectories(profileDirectory) };
}

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;
const invalidDirectory = () => new Error('旧版伙伴记忆目录不是应用资料目录中的实体目录。');

async function physicalDirectory(directory: string): Promise<boolean> {
  try {
    const stat = await lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(path.toNamespacedPath(directory), path.toNamespacedPath(await realpath(directory))) !== '') throw invalidDirectory();
    return true;
  } catch (error) {
    if (codeOf(error) !== 'ENOENT') throw error;
    return false;
  }
}

async function hasReceipt(filename: string): Promise<boolean> {
  try {
    const stat = await lstat(filename);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('旧版记忆清理回执无效。');
    return true;
  } catch (error) {
    if (codeOf(error) !== 'ENOENT') throw error;
    return false;
  }
}

async function once(filename: string, clean: () => Promise<void>): Promise<void> {
  if (await hasReceipt(filename)) return;
  await clean();
  try { await (await open(filename, 'wx')).close(); } catch (error) {
    if (codeOf(error) !== 'EEXIST' || !await hasReceipt(filename)) throw error;
  }
}

async function removeEmpty(directory: string): Promise<void> {
  try { await rmdir(directory); } catch (error) {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(codeOf(error) || '')) throw error;
  }
}

async function removeDshReceipts(directory: string, prefix: RegExp): Promise<void> {
  if (!await physicalDirectory(directory)) return;
  for await (const entry of await opendir(directory)) {
    // The DSH bridge derives each final receipt's filename from the event ID.
    // A matching directory or a .json extension alone does not prove ownership.
    if (!/^[0-9a-f]{64}\.json$/u.test(entry.name)) continue;
    const filename = path.join(directory, entry.name);
    const stat = await lstat(filename);
    if (stat.isSymbolicLink()) throw invalidDirectory();
    if (!stat.isFile()) continue;
    let eventId: unknown;
    try { eventId = JSON.parse(await readFile(filename, 'utf8'))?.eventId; } catch (error) {
      if (error instanceof SyntaxError) continue;
      throw error;
    }
    if (typeof eventId === 'string' && prefix.test(eventId) && createHash('sha256').update(eventId).digest('hex') + '.json' === entry.name) await unlink(filename);
  }
  await removeEmpty(directory);
}

async function visitKnownDirectories(directory: string, names: RegExp, visit: (directory: string) => Promise<void>): Promise<void> {
  if (!await physicalDirectory(directory)) return;
  for await (const entry of await opendir(directory)) {
    if (!names.test(entry.name)) continue;
    const child = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) throw invalidDirectory();
    if (!entry.isDirectory() || !await physicalDirectory(child)) continue;
    await visit(child);
    await removeEmpty(child);
  }
  await removeEmpty(directory);
}

async function retireEncoder(companion: string): Promise<void> {
  const encoder = path.join(companion, 'memory-encoder');
  if (!await physicalDirectory(encoder)) return;
  await removeDshReceipts(path.join(encoder, '.worldlinebox-brain'), /^capture-(?:v3-)?memory-/u);
  await removeEmpty(encoder);
}

async function finishIndependent(cleanups: Promise<void>[]): Promise<void> {
  const results = await Promise.allSettled(cleanups);
  const failure = results.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
}

async function retireWork(companion: string): Promise<void> {
  const hash = /^[0-9a-f]{64}$/u;
  await finishIndependent([
    retireEncoder(companion),
    visitKnownDirectories(path.join(companion, 'memory-maintenance'), hash, audience =>
      visitKnownDirectories(audience, /^maintenance-[0-9a-f]{64}$/u, job =>
        removeDshReceipts(path.join(job, '.worldlinebox-brain'), /^memory-maintenance-/u))),
    visitKnownDirectories(path.join(companion, 'memory-review'), hash, review =>
      removeDshReceipts(path.join(review, '.worldlinebox-brain'), /^memory-review-/u)),
  ]);
}

const backupName = 'legacy-memory-backup';
const backupMarker = '.worldlinebox-legacy-memory-v1';
const recoveryNote = `WorldlineBox 旧版伙伴记忆离线备份 v1

本目录按原相对路径保留升级前的 memory、memory-encoder/capture-plans 和 memory-encoder/capture-results。
新版伙伴只使用 vcp-memory-v5，不读取这里的内容、配置或凭据。临时模型任务回执不在备份范围内。

1. 完全退出应用。将本目录复制到仅自己可读的位置，保留数据库及其同名附属文件。旧配置和原文可能含私密信息。
2. 在副本的 memory 下按 worldlinebox-scope.json 核对伙伴和会话，再查看 dailynote 与 sessions 中的原文。
3. 确认来源、授权及撤回状态后，在对应会话的记忆工作台手动添加仍需使用的内容。不要运行旧插件或用备份覆盖正在使用的资料目录。

文件占用或同名冲突会使相应旧目录保留在原位。请先备份两处，解除占用或另存冲突目录后重启。
清理一位伙伴的资料时会一并清除能核实归属的备份。无法确定归属的旧文件及自行导出的副本需自行核对和删除。
`;

async function prepareBackup(backup: string): Promise<void> {
  if (!await physicalDirectory(backup)) await mkdir(backup, { mode: 0o700 });
  if (!await physicalDirectory(backup)) throw invalidDirectory();
  const marker = path.join(backup, backupMarker), instructions = path.join(backup, 'README.txt');
  if (!await hasReceipt(marker)) {
    if ((await readdir(backup)).length) throw Error('旧版记忆备份目录已被占用。');
    await (await open(marker, 'wx', 0o600)).close();
  }
  if (!await hasReceipt(instructions)) await writeFile(instructions, recoveryNote, { flag: 'wx', mode: 0o600 });
  const encoder = path.join(backup, 'memory-encoder');
  if (!await physicalDirectory(encoder)) await mkdir(encoder, { mode: 0o700 });
}

async function retireIndex(companion: string): Promise<void> {
  const previous = ['memory', path.join('memory-encoder', 'capture-plans'), path.join('memory-encoder', 'capture-results')];
  const backup = path.join(companion, backupName);
  let ready: Promise<void> | undefined;
  await finishIndependent(previous.map(async name => {
    const directory = path.join(companion, name);
    if (!await physicalDirectory(path.dirname(directory)) || !await physicalDirectory(directory)) return;
    await (ready ??= prepareBackup(backup));
    const target = path.join(backup, name);
    if (!await physicalDirectory(path.dirname(target)) || await physicalDirectory(target))
      throw Error('旧版伙伴记忆备份已存在，保留两份资料待核对。');
    // One same-volume rename per directory keeps SQLite sidecars and unknown
    // files together. A locked source stays in place for the next launch.
    await rename(directory, target);
  }));
}

const retiring = new Map<string, Promise<void>>();
/** Quiesce any in-progress rename before planning an explicit user erasure.
 * A failed upgrade can leave both the original and archived locations. */
export async function legacyMemoryCleanupLocations(companion: string) {
  await retiring.get(path.dirname(path.resolve(companion)))?.catch(() => undefined);
  const backup = path.join(companion, backupName);
  const archived = await physicalDirectory(backup) && await hasReceipt(path.join(backup, backupMarker));
  const pending = !await hasReceipt(path.join(companion, '.vcp-v5-legacy-memory-retired')) && await physicalDirectory(path.join(companion, 'memory'));
  return { archive: archived ? backupName : undefined, pending };
}
function retireLegacyDirectories(profileDirectory: string): Promise<void> {
  const absolute = path.resolve(profileDirectory);
  const active = retiring.get(absolute);
  if (active) return active;
  const retirement = retireProfile(absolute).finally(() => retiring.delete(absolute));
  retiring.set(absolute, retirement);
  return retirement;
}

async function retireProfile(directory: string): Promise<void> {
  if ((await lstat(directory)).isSymbolicLink()) throw invalidDirectory();
  const profile = path.toNamespacedPath(await realpath(directory));
  const companion = path.join(profile, 'companion-bot-v2');
  await mkdir(companion, { recursive: true });
  if (!await physicalDirectory(companion)) throw invalidDirectory();
  // Each stage commits independently. A locked old index cannot prevent the
  // second stage from retiring its queue receipts, or revoke a previous marker.
  let indexError: unknown;
  try { await once(path.join(companion, '.vcp-v5-legacy-memory-retired'), () => retireIndex(companion)); }
  catch (error) { indexError = error; }
  await once(path.join(companion, '.vcp-v5-legacy-work-retired'), () => retireWork(companion));
  if (indexError) throw indexError;
}
