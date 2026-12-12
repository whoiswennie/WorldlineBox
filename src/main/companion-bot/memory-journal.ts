import { Worker } from 'node:worker_threads';
import journalPage from '../../../resources/vcp-memory/lib/journal-page.cjs?raw';
import sourceReader from './memory-source-reader.cjs?raw';

export interface JournalFilter { query?: string; tag?: string; cursor?: string; limit?: number }
export interface IndexProbe { id: string; operation: 'remember' | 'update' | 'organize' }
export interface IndexReceipt { id:string; state: 'indexed' | 'pending' | 'discard'; noteId?: string; at?: string; missing?: boolean }
export interface MaintenanceProbe {
  sources: Array<{ id: string; checksum: string }>;
  settlingMs?: number;
}
export interface MaintenanceEvidence {
  revision: string;
  stale: string[];
  /** Absent = not verifiable, null = confirmed empty, otherwise earliest possible work. */
  earliest?: number | null;
}
type JournalRequest = { kind: 'sources' } | {kind:'maintenance'; input:MaintenanceProbe} | { kind:'indexed'; input:IndexProbe[] } | { kind: 'catalog'; input: JournalFilter } | { kind: 'note'; input: { id: string } };
export type JournalReadMetrics = { operation: string; durationMs: number; cold: boolean; reusedStats: boolean; legacy: boolean; failed: boolean };
interface Result<T> { result: T; error?: { message: string; code?: string }; reused: boolean }

/** One small reader for the workspace, independent of resident model workers.
 * Serialize access so a physical-note verification cannot overlap another
 * transaction. Close the read handle on idle, profile cleanup or shutdown. */
export class MemoryJournal {
  private worker?: Worker;
  private readonly exits = new Set<Promise<void>>();
  private idle?: ReturnType<typeof setTimeout>;
  private queue = Promise.resolve();

  constructor(private readonly diagnostic?: (value: JournalReadMetrics) => void) {}

  private open() {
    if (this.worker) return this.worker;
    try {
      const worker = new Worker(journalPage + '\n' + sourceReader, { eval: true, name: 'VCP journal reader' });
      const retire = () => { if (this.worker === worker) this.worker = undefined; };
      worker.once('error', retire);
      const exited = new Promise<void>(resolve => worker.once('exit', () => { retire(); resolve(); }));
      this.exits.add(exited);
      void exited.then(() => this.exits.delete(exited));
      return this.worker = worker;
    } catch (cause) {
      throw Object.assign(new Error('无法启动来源账本读取线程。', { cause }), { code: 'MEMORY_READER_UNAVAILABLE' });
    }
  }

  read<T>(file: string, request: JournalRequest): Promise<T> {
    const started = performance.now();
    const read = this.queue.then(async () => {
      clearTimeout(this.idle);
      const cold = !this.worker;
      const worker = this.open();
      const response = await new Promise<Result<T>>((resolve, reject) => {
        const cleanup = () => {
          worker.off('message', message);
          worker.off('error', failed);
          worker.off('exit', exited);
        };
        const message = (value: Result<T>) => { cleanup(); resolve(value); };
        const failed = (cause: unknown) => {
          cleanup();
          this.worker = undefined;
          reject(Object.assign(new Error('来源账本读取未完成。', { cause }), { code: 'MEMORY_READER_UNAVAILABLE' }));
        };
        const exited = () => failed(undefined);
        worker.once('error', failed);
        worker.once('exit', exited);
        worker.once('message', message);
        try { worker.postMessage({ file, request }); }
        catch (cause) { failed(cause); void worker.terminate(); }
      });
      this.idle = setTimeout(() => { void this.close(); }, 15_000);
      this.idle.unref?.();
      try { this.diagnostic?.({ operation: 'journal.' + request.kind, durationMs: Math.round(performance.now() - started),
        cold, reusedStats: response.reused, legacy: response.result === null, failed: !!response.error }); } catch { /* Telemetry cannot change a read. */ }
      if (response.error) throw Object.assign(new Error(response.error.message), { code: response.error.code });
      return response.result;
    });
    this.queue = read.then(() => undefined, () => undefined);
    return read;
  }

  close(): Promise<void> {
    // Queue closure alongside reads so shutdown also waits for an idle close
    // or an errored worker that has not yet released its SQLite connection.
    return this.queue = this.queue.then(async () => {
      clearTimeout(this.idle);
      const worker = this.worker;
      this.worker = undefined;
      if (worker) {
        try { worker.postMessage({}); }
        catch { void worker.terminate(); }
      }
      await Promise.all(this.exits);
    });
  }
}
