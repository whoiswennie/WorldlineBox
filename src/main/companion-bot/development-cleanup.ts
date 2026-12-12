import path from 'node:path';
import { lstat, mkdir, realpath, rm, unlink } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

/** Retry short-lived sharing violations, not path validation or content errors.
 * The operation repeats ownership checks because a path may change meanwhile. */
export async function retryBusyFile<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await operation(); }
    catch (error) {
      if (attempt >= 4 || !['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY', 'EMFILE', 'ENFILE'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await delay(50 * (attempt + 1));
    }
  }
}

/** Resolve the application-owned root and every child, including a missing
 * leaf's existing parents. A directory junction must never widen an erasure. */
export async function managedChild(root: string, target: string, kind: 'directory' | 'file' | 'still' = 'directory'): Promise<boolean> {
  const base = path.resolve(root), resolved = path.resolve(target), relative = path.relative(base, resolved);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw Error('清理目标不在指定资料目录中。');
  let current = base;
  for (const part of ['', ...relative.split(path.sep)]) {
    if (part) current = path.join(current, part);
    let info;
    try { info = await lstat(current); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
    const file = current === resolved && kind !== 'directory';
    const sharedStill = kind === 'still' && /^[a-f0-9-]{36}\.jpg(?:\.part)?$/u.test(part);
    if (info.isSymbolicLink() || (file ? !info.isFile() || !sharedStill && info.nlink !== 1 : !info.isDirectory()))
      throw Error('清理目标含链接或不是独立的应用资料。');
  }
  try {
    const realRoot = await realpath(base);
    if (path.relative(path.resolve(realRoot, relative), await realpath(resolved)) !== '') throw Error('清理目标的真实路径越出指定资料目录。');
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
  return true;
}

export async function ensureManagedDirectory(root: string, target: string): Promise<void> {
  if (!await managedChild(root, target)) {
    await mkdir(target, { recursive: true });
    if (!await managedChild(root, target)) throw Error('无法准备应用资料目录。');
  }
}

export async function removeManagedFile(root: string, file: string, kind: 'file' | 'still' = 'file'): Promise<void> {
  await retryBusyFile(async () => {
    if (!await managedChild(root, file, kind)) return;
    // Preprocessing deliberately hard-links identical screenshots. Unlink
    // only this observation's name, never change attributes of the inode.
    if (kind === 'still') {
      try { await unlink(file); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    } else await rm(file, { force: true });
  });
}

export async function removeManagedChild(root: string, target: string): Promise<void> {
  await retryBusyFile(async () => {
    if (await managedChild(root, target)) await rm(path.resolve(target), { recursive: true, force: true });
  });
}
