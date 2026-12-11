import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import type { BotDataCleanup } from '../../shared/companion-bot';
import workerSource from './data-cleanup-worker.cjs?raw';
import { builtinBotCompanion } from '../../shared/builtin-bot-companions';

interface CleanupJob extends BotDataCleanup { requestId: string; all?: boolean; deleteProfile?: boolean; targets?:string[]; finished?:number; afterEvent?:string }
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
    await mkdir(this.directory, { recursive: true });
    const file = path.join(this.directory, job.id + '.json'), temporary = file + '.tmp';
    await writeFile(temporary, JSON.stringify(job), { mode: 0o600 }); await rename(temporary, file);
    this.jobs.set(job.id, job); this.options.changed();
  }
  private async load(): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    for (const file of await readdir(this.directory)) if (/^[a-f0-9-]{36}\.json$/.test(file)) {
      const job = JSON.parse(await readFile(path.join(this.directory, file), 'utf8')) as CleanupJob;
      if (job.id + '.json' !== file || !job.companionId || !job.requestId || !['pending','running','retrying','completed'].includes(job.status)) throw Error('伙伴清理记录损坏，已停止接收新的伙伴消息。');
      job.all ??= false;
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
      await this.save({ ...job, status: 'running', phase: 'stopping', error: undefined });
      if (job.afterEvent && !this.fenced) await this.options.finishReply?.(job.afterEvent);
      if (this.closed) return;
      this.fenced = true;
      await this.options.quiesce();
      if (this.closed) return;
      const targets = job.targets ?? [job.companionId];
      for (let i=job.finished ?? 0; i<targets.length; i++) {
        const target=targets[i]!;
        if (job.deleteProfile) {
          if (job.all || builtinBotCompanion(target) || !this.options.eraseNativeProfile) throw Error('不能删除此伙伴档案。');
          await this.options.eraseNativeProfile(target);
        }
        await this.erase(job,target,i);
        await this.save({...this.jobs.get(job.id)!,finished:i+1});
        const plan = path.join(this.directory, (i ? job.id + '-' + i : job.id) + '.plan.sqlite');
        await unlink(plan).catch(error => { if (error.code !== 'ENOENT') this.options.report?.(error); });
      }
      await this.save({ ...this.jobs.get(job.id)!, status: 'completed', phase: 'completed', completedAt: new Date().toISOString(), error: undefined });
      this.fenced = [...this.jobs.values()].some(entry=>entry.status!=='completed');
      this.options.resume(this.jobs.get(job.id)!); this.options.changed();
    } catch (error) {
      if (this.closed) return;
      const retrying: CleanupJob = { ...this.jobs.get(job.id)!, status:'retrying', error:error instanceof Error ? error.message : String(error) };
      try { await this.save(retrying); } catch (saveError) { this.options.report?.(saveError); }
      this.options.report?.(error);
      this.retry = setTimeout(()=>{this.retry=undefined;this.wake();},3000); this.retry.unref?.();
    }
  }
  private async erase(job:CleanupJob, companionId:string, index:number) {
      const nativeModule = createRequire(path.join(this.options.moduleRoot ?? process.cwd(), 'package.json')).resolve('better-sqlite3');
      await new Promise<void>((resolve, reject) => {
        const worker = new Worker(workerSource, { eval: true, name: 'WorldlineBox companion data cleanup',
          workerData: { root: this.options.root, job:{...job,companionId,id:index ? job.id+'-'+index : job.id}, nativeModule } }); this.worker = worker;
        let complete = false;
        worker.on('message', (message: { phase?: BotDataCleanup['phase']; removed?: number; complete?: boolean; error?: string }) => {
          if (message.error) { reject(new Error(message.error)); return; }
          const current = this.jobs.get(job.id)!;
          this.jobs.set(job.id, { ...current, ...(message.phase ? { phase: message.phase } : {}), removed: message.removed ?? current.removed });
          this.options.changed();
          if (message.complete) complete = true;
        });
        worker.once('error', reject);
        worker.once('exit', code => { this.worker = undefined; if (complete && code === 0) resolve(); else reject(new Error(`伙伴后台清理中断 (${code})，会继续原清理。`)); });
      });

  }
  async close(): Promise<void> {
    this.closed = true; clearTimeout(this.retry); await this.starting.catch(() => undefined);
    await this.admissions; await this.worker?.terminate(); await this.running;
  }
}
