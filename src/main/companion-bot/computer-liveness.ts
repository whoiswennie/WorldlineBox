import { randomUUID } from 'node:crypto';
import type { ComputerWire } from './computer-wire';

// One outstanding challenge per authenticated SSH channel. The server sends
// the first ping before its catalog when the client advertised support.
// Older pairs still exchange catalogs and use SSH keepalives.
export class ComputerLiveness {
  private catalog = false;
  private resolveReady!: (ok: boolean) => void;
  readonly ready = new Promise<boolean>(resolve => { this.resolveReady = resolve; });
  private lastReply?: number;
  private pending?: { id: string; started: number; result: Promise<boolean>; finish(ok: boolean): void };
  constructor(private readonly wire: ComputerWire, private enabled: boolean) {}

  get online() {
    return this.catalog && (!this.enabled || this.lastReply !== undefined) && !this.expired;
  }
  get expired() {
    const since = this.pending?.started ?? this.lastReply;
    return since !== undefined && Date.now() - Math.max(since, this.wire.lastFileProgress) >= 15_000;
  }
  receivedCatalog() {
    this.catalog = true;
    if (this.online) this.resolveReady(true);
  }
  ping(id: string) {
    if (!this.enabled) {
      this.enabled = true;
      this.tick();
    }
    this.wire.send({ type:'pong', id });
  }
  pong(id: string) {
    if (!this.pending || this.pending.id !== id) return;
    this.lastReply = Date.now();
    this.pending.finish(true);
    if (this.online) this.resolveReady(true);
    this.pending = undefined;
  }
  tick() {
    if (this.enabled && !this.pending) void this.probe();
  }
  confirm() {
    if (!this.online) return Promise.resolve(false);
    if (!this.enabled || (this.lastReply && Date.now() - this.lastReply < 1_000)) return Promise.resolve(true);
    return this.probe();
  }
  private probe() {
    if (this.pending) return this.pending.result;
    const id = randomUUID();
    let finish!: (ok: boolean) => void;
    const result = new Promise<boolean>(resolve => { finish = resolve; });
    this.pending = { id, started: Date.now(), result, finish };
    try { this.wire.send({ type:'ping', id }); }
    catch { this.wire.close(); }
    return result;
  }
  close() {
    this.resolveReady(false);
    this.pending?.finish(false);
    this.pending = undefined;
    this.catalog = false;
  }
}
