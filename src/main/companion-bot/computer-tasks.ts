import { sha } from './computer-transport';
import type { ComputerAgent } from '../../shared/computer-link';
import type { ComputerStore } from './computer-store';
import type { ComputerWire, Packet, Payload } from './computer-wire';

type Request = Extract<Packet, { type: 'ask' }>;
export interface ComputerTurn {
  draft(text: string): void;
  signal: AbortSignal;
  files: Payload[];
  context?: Request['context'];
  peer: string;
  agent: string;
  thread: string;
  sender?: string;
  content: string;
  requestId: string;
}
export type ComputerReply = { content: string; files: Payload[] };
interface Task {
  peer: string;
  agent: string;
  wire: ComputerWire;
  incoming: boolean;
  cancel(reason: string): void;
  draft?(text: string): void;
  finish?(result: ComputerReply): void;
}

// Correlate the wire request with the host's existing inbox event. Only the
// receiving machine runs inference. It never receives the originator's tools.
export class ComputerTasks {
  private active = new Set<Task>();
  private pending = new Map<string, Task>();
  constructor(
    private store: ComputerStore,
    private run: (turn: ComputerTurn) => Promise<ComputerReply>,
    private allowed: (peer: string, agent: string) => boolean,
  ) {}
  busyWith(peer: string) {
    return [...this.active].some((t) => t.peer === peer);
  }
  disconnect(peer: string) {
    for (const t of this.active) if (t.peer === peer) t.cancel('设备连接中断，请核对后再发送。');
  }
  revoke(peer: string, remote: ComputerAgent[]) {
    for (const t of this.active)
      if (t.peer === peer && (t.incoming ? !this.allowed(peer, t.agent) : !remote.some((a) => a.id === t.agent)))
        t.cancel('对方伙伴已不可用。');
  }
  ask(wire: ComputerWire, turn: ComputerTurn, sender?: ComputerAgent) {
    turn.signal.throwIfAborted();
    if (this.active.size >= 16) throw Error('设备请求过多，请稍后重试。');
    const id = turn.requestId;
    if (this.pending.has(id)) throw Error('请求已发送。');
    return new Promise<ComputerReply>((resolve, reject) => {
      const abort = () => {
        task.cancel('已停止');
        try {
          wire.send({ type: 'stop', id });
        } catch {
          /* already disconnected */
        }
      };
      const timer = setTimeout(abort, 600000);
      timer.unref();
      const clear = () => {
        clearTimeout(timer);
        turn.signal.removeEventListener('abort', abort);
        this.active.delete(task);
        this.pending.delete(id);
      };
      const task: Task = {
        peer: turn.peer,
        agent: turn.agent,
        wire,
        incoming: false,
        draft: turn.draft,
        cancel: (reason) => {
          clear();
          reject(Error(reason));
        },
        finish: (result) => {
          clear();
          resolve(result);
        },
      };
      this.pending.set(id, task);
      this.active.add(task);
      turn.signal.addEventListener('abort', abort, { once: true });
      try {
        wire.send(
          {
            type: 'ask',
            id,
            target: turn.agent,
            sender: sender && { id: sender.id, name: sender.name },
            thread: sha(turn.thread),
            content: turn.content,
            context: turn.context,
          },
          turn.files,
        );
      } catch (error) {
        clear();
        reject(error);
      }
    });
  }
  private async answer(peer: string, wire: ComputerWire, agent: ComputerAgent, packet: Request, files: Payload[]) {
    const { id } = packet;
    const controller = new AbortController();
    const timer = setTimeout(() => task.cancel('超时'), 600000);
    timer.unref();
    const task: Task = {
      peer,
      agent: agent.id,
      wire,
      incoming: true,
      cancel: () => {
        if (controller.signal.aborted) return;
        controller.abort();
        try {
          wire.send({ type: 'failed', id });
        } catch {
          /* offline */
        }
      },
    };
    const key = peer + ':' + id;
    this.active.add(task);
    this.pending.set(key, task);
    try {
      let last = 0;
      const result = await this.run({
        peer, requestId: id, agent: agent.id, sender: packet.sender?.id,
        thread: packet.thread ?? sha(id), content: packet.content, files,
        context: packet.context,
        signal: controller.signal,
        draft: (value) => {
          if (!controller.signal.aborted && this.allowed(peer, agent.id) && Date.now() - last >= 250) {
            last = Date.now();
            wire.send({ type: 'draft', id, content: value });
          }
        },
      });
      controller.signal.throwIfAborted();
      if (!this.allowed(peer, agent.id)) throw Error();
      wire.send({ type: 'done', id, content: result.content }, result.files);
    } catch {
      task.cancel('交付失败');
    } finally {
      clearTimeout(timer);
      this.active.delete(task);
      this.pending.delete(key);
    }
  }
  receive(
    peer: string,
    wire: ComputerWire,
    local: ComputerAgent[],
    packet: Exclude<Packet, { type: 'catalog' | 'avatar' | 'avatar.get' | 'note' | 'received' | 'ping' | 'pong' | 'schedule' | 'schedule.result' }>,
    files: Payload[],
  ) {
    if (packet.type === 'ask') {
      const agent = local.find((a) => a.id === packet.target);
      const sender =
        packet.sender && this.store.peers.get(peer)?.agents.find((actor) => actor.id === packet.sender!.id);
      if (
        (packet.sender && !sender) ||
        !agent ||
        !this.allowed(peer, agent.id) ||
        this.active.size >= 16 ||
        !this.store.claim(peer, packet.id)
      ) {
        wire.send({ type: 'failed', id: packet.id });
        return;
      }
      void this.answer(peer, wire, agent, { ...packet, sender }, files);
      return;
    }
    const task = this.pending.get(packet.type === 'stop' ? peer + ':' + packet.id : packet.id);
    if (!task || task.wire !== wire || task.peer !== peer) return;
    if (packet.type === 'stop' || packet.type === 'failed') task.cancel('对方未完成任务，请确认伙伴状态。');
    else if (packet.type === 'draft') task.draft?.(packet.content);
    else task.finish?.({ content: packet.content, files });
  }
}
