import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { createZstdDecompress } from 'node:zlib';
import BetterSqlite3 from 'better-sqlite3';
import type { BotTaskSql } from '../companion-bot/store';
import { assertOwnedDirectory, atomicJson, readJson, removeManaged } from './files';

type Registry = {
  global: { workspaceIds: string[]; defaultWorkspaceId?: string; archivedSessionIds?: string[]; pinnedSessionIds?: string[] };
  tables: {
    workspaces: Record<string, { defaultEnvironmentId: string; sessionIds: string[] } | { path: string; sessionIds: string[] }>;
    environments?: Record<string, { resources: { kind: 'dir'; path: string }[] }>;
  };
};
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const inside = (base: string, value: string) => {
  const rel = path.relative(base, value);
  return !rel || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
};
// The native JSONL backend uses a lossy directory key. Use it only to
// shortlist folders; the immutable header decides which logs belong to us.
function projectPrefix(cwd: string) {
  const slug = cwd.replace(/[\\/:]+/g, '-').replace(/[^A-Za-z0-9._-]/g, ch => '~' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0'));
  return '--' + slug.replace(/^-+/, '').slice(0,251).toLowerCase();
}
async function entries(dir: string) {
  try { return await readdir(dir, { withFileTypes: true }); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
}
export function companionDataDirectories(root: string, id: string) {
  const dirs = [path.join(root,'workspaces',hash(id)), path.join(root,'presence-learning',hash(id))];
  const selectedWorkspaces:string[]=[];
  const Database = BetterSqlite3 as { new(file: string, options: {readonly: boolean; fileMustExist: boolean}): BotTaskSql & {close(): void} };
  const db = new Database(path.join(root,'bot.sqlite'), { readonly: true, fileMustExist: true });
  try {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='bot_metadata'").get()) {
      const history = db.prepare('SELECT value FROM bot_metadata WHERE key=?').get('workspace-folders:'+id) as {value:string}|undefined;
      const folders:unknown = JSON.parse(history?.value ?? '[]');
      if (Array.isArray(folders)) for (const folder of folders) {
        if (typeof folder==='string' && path.isAbsolute(folder) && path.basename(path.resolve(folder))==='WorldlineBox-'+hash(id).slice(0,16)) selectedWorkspaces.push(path.resolve(folder));
      }
    }
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='bot_maintenance_settings'").get()) {
      for (const row of db.prepare("SELECT DISTINCT domain_key FROM bot_maintenance_settings WHERE json_extract(scope_json,'$.companionId')=?").all(id) as {domain_key:string}[])
        if (/^[a-f0-9]{64}$/.test(row.domain_key)) dirs.push(path.join(root,'vcp-maintenance-v2','plans',row.domain_key));
      for (const row of db.prepare("SELECT id FROM bot_memory_jobs WHERE kind='maintenance' AND json_extract(payload_json,'$.operation')='review' AND domain_key IN (SELECT domain_key FROM bot_maintenance_settings WHERE json_extract(scope_json,'$.companionId')=?)").all(id) as {id:string}[]) {
        const counter = db.prepare('SELECT value FROM bot_metadata WHERE key=?').get('maintenance-review-admission:'+row.id) as {value:string}|undefined;
        const latest = Number(counter?.value ?? 0);
        if (!Number.isSafeInteger(latest) || latest < 0) throw Error('核验任务记录无效。');
        for (let n=0; n<=latest; n++) dirs.push(path.join(root,'vcp-maintenance-v2','reviews',hash(JSON.stringify(row.id+':'+n))));
      }
    }
    return {managed:dirs,selectedWorkspaces};
  } finally { db.close(); }
}
async function header(file: string) {
  if ((await lstat(file)).isSymbolicLink()) throw Error('DSH 会话日志不能是链接。');
  const stream = createReadStream(file), zipped = file.endsWith('.zstd') ? createZstdDecompress() : undefined;
  if (zipped) stream.on('error', error => zipped.destroy(error));
  const lines = createInterface({ input: zipped ? stream.pipe(zipped) : stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) return JSON.parse(line) as {id: string; cwd?: string};
    throw Error('DSH 会话日志缺少头部。');
  } finally { lines.close(); zipped?.destroy(); stream.destroy(); }
}
export async function nativeProfileData(home: string, roots: string[], erase: boolean): Promise<boolean> {
  const owned = (cwd?: string) => !!cwd && path.isAbsolute(cwd) && roots.some(root => inside(root,cwd));
  const registryPath = path.join(home,'storages','workspace.json');
  const registry = await readJson<Registry>(registryPath);
  // An offline profile can still be awaiting its first native v3 migration.
  const environments = registry?.tables.environments;
  const workspaces = Object.entries(registry?.tables.workspaces ?? {}).filter(([,row]) => {
    if ('path' in row) return owned(row.path);
    const resources = environments?.[row.defaultEnvironmentId]?.resources;
    return resources?.length && resources.every(resource => owned(resource.path));
  });
  const sessions = path.join(home,'sessions'), prefixes = roots.map(projectPrefix);
  const projects = (await entries(sessions)).filter(entry => entry.isDirectory() && prefixes.some(prefix => entry.name.toLowerCase().startsWith(prefix)));
  if (!erase) return !!(workspaces.length || projects.length);
  const sessionIds = new Set<string>();
  const sessionDirs: string[] = [];
  for (const project of projects) {
    const directory = path.join(sessions,project.name);
    await assertOwnedDirectory(home,directory);
    for (const session of await entries(directory)) {
      if (!session.isDirectory()) continue;
      const dir = path.join(directory,session.name);
      const artifacts = (await entries(dir)).filter(f => /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/u.test(f.name));
      if (!artifacts.length) continue;
      const meta = await header(path.join(dir,artifacts[0]!.name));
      if (!owned(meta.cwd)) continue;
      sessionIds.add(meta.id); sessionDirs.push(dir);
    }
  }
  // Membership no longer proves ownership of a log. Leave unrelated
  // sessions, their caches and any mixed workspace intact.
  // Cache names are opaque directory entries. Never resolve a path supplied by a log.
  const cache = path.join(home,'storages','session_projcache','sessions');
  for (const item of await entries(cache)) if (item.name.endsWith('.json') && sessionIds.has(item.name.slice(0,-5))) {
    await assertOwnedDirectory(home,cache);
    if (!item.isFile()) throw Error('DSH 投影缓存路径无效。');
    await removeManaged(home,path.join(cache,item.name));
  }
  for (const dir of sessionDirs) await removeManaged(home,dir);
  for (const project of projects) {
    const dir = path.join(sessions,project.name);
    if (!(await entries(dir)).length) await removeManaged(home,dir);
  }
  if (registry && (workspaces.length || sessionIds.size)) {
    await assertOwnedDirectory(home,path.dirname(registryPath));
    if ((await lstat(registryPath)).isSymbolicLink()) throw Error('DSH 工作区索引不能是链接。');
    const deleted = new Set(workspaces.filter(([,row]) => row.sessionIds.every(id => sessionIds.has(id))).map(([id]) => id));
    registry.global.workspaceIds = registry.global.workspaceIds.filter(id => !deleted.has(id));
    if (registry.global.defaultWorkspaceId && deleted.has(registry.global.defaultWorkspaceId)) delete registry.global.defaultWorkspaceId;
    for (const field of ['archivedSessionIds','pinnedSessionIds'] as const)
      if (registry.global[field]) registry.global[field] = registry.global[field].filter(id => !sessionIds.has(id));
    for (const id of deleted) {
      const row = registry.tables.workspaces[id]!;
      delete registry.tables.workspaces[id];
      if (environments && 'defaultEnvironmentId' in row && !Object.values(registry.tables.workspaces).some(other =>
        'defaultEnvironmentId' in other && other.defaultEnvironmentId === row.defaultEnvironmentId)) delete environments[row.defaultEnvironmentId];
    }
    for (const row of Object.values(registry.tables.workspaces)) row.sessionIds = row.sessionIds.filter(id => !sessionIds.has(id));
    await atomicJson(registryPath,registry);
  }
  return !!(workspaces.length || sessionDirs.length);
}
