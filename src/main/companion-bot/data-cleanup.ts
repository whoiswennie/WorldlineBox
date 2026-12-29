import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import type { BotDataCleanup } from '../../shared/companion-bot';
import workerSource from './data-cleanup-worker.cjs?raw';
import { managedChild, retryBusyFile } from './development-cleanup';
import { legacyMemoryCleanupLocations } from './memory-generation';
import { builtinBotCompanion } from '../../shared/builtin-bot-companions';

interface CleanupJob extends BotDataCleanup { requestId: string; all?: boolean; deleteProfile?: boolean; targets?:string[]; finished?:number; nativeFinished?:number; afterEvent?:string }
interface Options {
  root: string;
  moduleRoot?: string;
  quiesce(): Promise<void>;
  finishReply?(eventId:string):Promise<void>;
  eraseNativeProfile?(companionId: string): Promise<void>;
  changed(): void;
  resume(job: CleanupJob): void;
  report?(error: unknown): void;
}

/** One durable, restartable erasure at a time. Main only handles small receipts;
 * the worker owns planning, SQL batches, traversal and physical deletion. */
export class BotDataCleanupService {
  private readonly jobs = new Map<string, CleanupJob>();
  private readonly directory: string;
  private readonly starting: Promise<void>;
  private admissions: Promise<void> = Promise.resolve();
  private running?: Promise<void>;
  private retry?: ReturnType<typeof setTimeout>;
  private worker?: Worker;
  private closed = false;
  private fenced = false;
  constructor(private readonly options: Options) {
    this.directory = path.join(options.root, 'data-cleanup');
    this.starting = this.load();
  }
  get busy(): boolean { return this.fenced; }
  async whenAvailable(): Promise<void> {
    await this.starting;
    while (this.fenced) {
      if (this.closed) throw Error('伙伴清理服务已关闭。');
      const failed = this.retry && [...this.jobs.values()].find(job => job.status === 'retrying');
      if (failed) throw Error('伙伴资料清理正在重试。' + (failed.error ?? ''));
      this.wake();
      await this.running;
    }
  }
  async ready(): Promise<void> { await this.starting; }
  private async save(job: CleanupJob): Promise<void> {
    const file = path.join(this.directory, job.id + '.json'), temporary = file + '.' + randomUUID() + '.tmp';
    let owned = false;
    try {
      if (!await managedChild(this.options.root, this.directory)) throw Error('伙伴清理记录目录缺失。');
      await writeFile(temporary, JSON.stringify(job), { mode: 0o600, flag: 'wx' });
      owned = true;
      await retryBusyFile(async () => {
        if (!await managedChild(this.options.root, temporary, 'file')) throw Error('伙伴清理记录暂存文件缺失。');
        await rename(temporary, file);
      });
      owned = false;
    } finally {
      if (owned) await this.removeFile(temporary).catch(error => this.options.report?.(error));
    }
    this.jobs.set(job.id, job); this.options.changed();
  }
  private async removeFile(file: string) {
    await retryBusyFile(async () => {
      if (await managedChild(this.options.root, file, 'file')) {
        try { await unlink(file); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      }
    });
  }
  private async removePlan(job: CleanupJob, index: number) {
    const plan = path.join(this.directory, (index ? job.id + '-' + index : job.id) + '.plan.sqlite');
    for (const suffix of ['-shm', '-wal', '-journal', '']) await this.removeFile(plan + suffix);
  }
  private async load(): Promise<void> {
    if (!await managedChild(this.options.root, this.directory)) await mkdir(this.directory, { recursive: true });
    if (!await managedChild(this.options.root, this.directory)) throw Error('伙伴清理记录目录缺失。');
    const files = await readdir(this.directory);
    for (const file of files) if (/^[a-f0-9-]{36}\.json$/.test(file)) {
      if (!await managedChild(this.options.root, path.join(this.directory, file), 'file')) continue;
      const job = JSON.parse(await readFile(path.join(this.directory, file), 'utf8')) as CleanupJob;
      if (job.id + '.json' !== file || !job.companionId || !job.requestId || !['pending','running','retrying','completed'].includes(job.status)) throw Error('伙伴清理记录损坏，已停止接收新的伙伴消息。');
      job.all ??= false;
      const targets = job.targets ?? [job.companionId];
      if (typeof job.all !== 'boolean' || (job.deleteProfile !== undefined && typeof job.deleteProfile !== 'boolean')
        || job.all && job.deleteProfile || !Array.isArray(targets) || targets[0] !== job.companionId || (job.targets && !job.deleteProfile)
        || targets.some(id => typeof id !== 'string' || !id || id === 'user' || (id === '*') !== job.all || job.deleteProfile && !!builtinBotCompanion(id))
        || [job.finished, job.nativeFinished].some(count => count !== undefined && (!Number.isSafeInteger(count) || count < 0 || count > targets.length)))
        throw Error('伙伴清理记录范围无效，已暂停清理。');
      // Earlier releases recorded completion before removing the plan.
      if (job.status === 'completed' && files.some(name => name.startsWith(job.id) && name.includes('.plan.sqlite'))) {
        for (let i = 0; i < targets.length; i++) await this.removePlan(job, i).catch(error => this.options.report?.(error));
      }
      this.jobs.set(job.id, job);
      if (job.status !== 'completed') this.fenced = true;
    }
    queueMicrotask(() => this.wake());
  }
  async status(companionId: string, onlyProfileDeletion = false): Promise<BotDataCleanup | undefined> {
    await this.starting;
    return [...this.jobs.values()].filter(job => (!onlyProfileDeletion || job.deleteProfile) && (job.companionId === companionId || job.targets?.includes(companionId) || job.all)).sort((a,b) => b.createdAt.localeCompare(a.createdAt))[0];
  }
  begin(companionId: string, requestId: string, all = false, deleteProfile = false, targets?:string[], afterEvent?:string): Promise<BotDataCleanup> {
    const admitted = this.admissions.then(() => this.admit(companionId, requestId, all, deleteProfile, targets, afterEvent));
    this.admissions = admitted.then(() => undefined, () => undefined);
    return admitted;
  }
  private async admit(companionId:string, requestId:string, all:boolean, deleteProfile:boolean, targets?:string[], afterEvent?:string): Promise<BotDataCleanup> {
    await this.starting;
    if (this.closed) throw Error('伙伴清理服务已关闭。');
    const previous = [...this.jobs.values()].find(job => job.requestId === requestId);
    if (!companionId || companionId === 'user' || (companionId === '*') !== all || !requestId) throw Error('无效的伙伴清理范围。');
    if (targets && (!deleteProfile || !targets.length || targets[0]!==companionId || targets.some(id=>!id || id==='*' || id==='user'))) throw Error('无效的伙伴删除清单。');
    if (deleteProfile && (all || (targets ?? [companionId]).some(id=>!!builtinBotCompanion(id)))) throw Error('内置伙伴不能删除。');
    if (previous) { if (previous.companionId !== companionId || previous.all !== all || !!previous.deleteProfile !== deleteProfile || JSON.stringify(previous.targets)!==JSON.stringify(targets)) throw Error('清理请求编号不匹配。'); return previous; }
    const active = [...this.jobs.values()].find(job => job.status !== 'completed');
    if (active && !deleteProfile) { if (active.companionId === companionId && active.all === all && !active.deleteProfile) return active; throw Error('正在清理伙伴资料，请等待完成。'); }
    const same = deleteProfile && [...this.jobs.values()].find(job=>job.deleteProfile && job.status!=='completed' && (targets ?? [companionId]).every(id=>(job.targets ?? [job.companionId]).includes(id)));
    if (same) return same;
    const job: CleanupJob = { id: randomUUID(), companionId, requestId, all, deleteProfile, targets, afterEvent, status: 'pending', phase: 'stopping', removed: 0, createdAt: new Date().toISOString() };
    await this.save(job);
    this.wake(); return job;
  }
  private wake(): void {
    if (this.closed || this.running || this.retry) return;
    const job = [...this.jobs.values()].find(job => job.status !== 'completed'); if (!job) return;
    this.running = this.run(job).finally(() => { this.running = undefined; if (!this.retry) this.wake(); });
  }
  private async run(job: CleanupJob): Promise<void> {
    try {
      if (!job.afterEvent) this.fenced = true;
      await this.save({ ...job, status: 'running', phase: 'stopping', error: undefined });
      if (job.afterEvent && !this.fenced) await this.options.finishReply?.(job.afterEvent);
      if (this.closed) return;
      this.fenced = true;
      await this.options.quiesce();
      if (this.closed) return;
      const targets = job.targets ?? [job.companionId];
      // A completed target may still have a locked plan. Retry that unlink
      // without replaying its SQL or deleting an already retired profile.
      for (let i = 0; i < (job.finished ?? 0); i++) await this.removePlan(job, i);
      for (let i=job.finished ?? 0; i<targets.length; i++) {
        const target=targets[i]!;
        if (job.deleteProfile) {
          if (job.all || builtinBotCompanion(target) || !this.options.eraseNativeProfile) throw Error('不能删除此伙伴档案。');
          if (i >= (job.nativeFinished ?? 0)) {
            await this.options.eraseNativeProfile(target);
            await this.save({ ...this.jobs.get(job.id)!, nativeFinished: i + 1 });
          }
        }
        await this.erase(job,target,i);
        await this.save({...this.jobs.get(job.id)!,finished:i+1});
        await this.removePlan(job, i);
      }
      await this.save({ ...this.jobs.get(job.id)!, status: 'completed', phase: 'completed', completedAt: new Date().toISOString(), error: undefined });
      this.fenced = [...this.jobs.values()].some(entry=>entry.status!=='completed');
      this.options.resume(this.jobs.get(job.id)!); this.options.changed();
    } catch (error) {
      if (this.closed) return;
      const retrying: CleanupJob = { ...this.jobs.get(job.id)!, status:'retrying', error:error instanceof Error ? error.message : String(error) };
      this.jobs.set(job.id, retrying);
      try { await this.save(retrying); } catch (saveError) { this.options.report?.(saveError); }
      this.options.report?.(error);
      this.retry = setTimeout(()=>{this.retry=undefined;this.wake();},3000); this.retry.unref?.();
    }
  }
  private async erase(job:CleanupJob, companionId:string, index:number) {
      const nativeModule = createRequire(path.join(this.options.moduleRoot ?? process.cwd(), 'package.json')).resolve('better-sqlite3');
      const legacy = await legacyMemoryCleanupLocations(this.options.root);
      await new Promise<void>((resolve, reject) => {
        const worker = new Worker(workerSource, { eval: true, name: 'WorldlineBox companion data cleanup',
          workerData: { root: this.options.root, job:{...job,companionId,id:index ? job.id+'-'+index : job.id}, nativeModule, legacy } }); this.worker = worker;
        let complete = false, failure: Error | undefined;
        worker.on('message', (message: { phase?: BotDataCleanup['phase']; removed?: number; complete?: boolean; error?: string }) => {
          if (message.error) { failure = new Error(message.error); return; }
          const current = this.jobs.get(job.id)!;
          this.jobs.set(job.id, { ...current, ...(message.phase ? { phase: message.phase } : {}), removed: message.removed ?? current.removed });
          this.options.changed();
          if (message.complete) complete = true;
        });
        // Wait for the thread exit even on failure. It owns both SQLite
        // handles until its finally block runs.
        worker.once('error', error => { failure ??= error instanceof Error ? error : new Error(String(error)); });
        worker.once('exit', code => {
          if (this.worker === worker) this.worker = undefined;
          if (failure) reject(failure);
          else if (complete && code === 0) resolve();
          else reject(new Error(`伙伴后台清理中断 (${code})，会继续原清理。`));
        });
      });

  }
  async close(): Promise<void> {
    this.closed = true; clearTimeout(this.retry); await this.starting.catch(() => undefined);
    await this.admissions; await this.worker?.terminate(); await this.running;
  }
}
