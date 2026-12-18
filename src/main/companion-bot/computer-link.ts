import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Duplex } from 'node:stream';
import {
  DEVICE_CHAT,
  PHONE_NOTE_COUNT,
  PHONE_NOTE_LIMIT,
  FILE_COUNT,
  FILE_LIMIT,
  type ComputerAgent,
  type ComputerRequest,
  type ComputerResult,
  type ComputerState,
} from '../../shared/computer-link';
import type { CompanionScheduleState, ScheduleCommand } from '../../shared/companion-schedule';
import { mobileToken } from '../../shared/mobile-access';
import type { MobileAddressBook } from './mobile-address-book';
import type { discoverComputers, LanHint } from './computer-discovery';
import { ComputerStore, type Pair } from './computer-store';
import { ComputerTasks } from './computer-tasks';
import type { ComputerTurn, ComputerReply } from './computer-tasks';
import {
  ConnectionFailure,
  dialComputer,
  makeInvite,
  parseInvite,
  sha,
  type ComputerAccess,
  type Endpoint,
  type Route,
} from './computer-transport';
import { ComputerLiveness } from './computer-liveness';
import { ComputerWire, fileName, type Packet, type Payload } from './computer-wire';


interface Options {
  root: string;
  name(): string;
  allowRemote(): boolean;
  local(): Promise<Array<ComputerAgent & { avatar?: string }>>;
  run(turn: ComputerTurn): Promise<ComputerReply>;
  schedule?(agent: string, command: ScheduleCommand): CompanionScheduleState;
  encrypt(token: string): string;
  decrypt(encrypted: string): string;
  changed?(): void;
  addresses?: MobileAddressBook;
  discover?: typeof discoverComputers;
  phones?(): { id: string; name: string; paused: boolean; connected: boolean }[];
  notifyPhone?(id: string): void;
}
type ScheduleResult = Extract<Packet, { type: 'schedule.result' }>['result'];
interface Connection {
  schedules: boolean;
  scheduleRequests: Map<string, (result: ScheduleResult) => void>;
  wire: ComputerWire;
  pending: Map<string, { timer: ReturnType<typeof setTimeout>; receipt?: (ok: boolean) => void }>;
  health: ComputerLiveness;
  opened: number;
  route: Route;
  catalog?: string;
  outbound: boolean;
}
const secret = () => randomBytes(32).toString('hex');

export class ComputerLink implements ComputerAccess {
  private store: ComputerStore;
  private tasks: ComputerTasks;
  private routes?: () => Endpoint;
  private connections = new Map<string, Connection>();
  private dialing = new Map<string, AbortController>();
  private connectionIssues = new Map<string, string>();
  private retry = new Map<string, number>();
  private discovery?: AbortController;
  private phoneOnline = new Set<string>();
  private local: ComputerAgent[] = [];
  private timer?: ReturnType<typeof setInterval>;
  private pending?: { code: string; expires: number; remote?: string };
  private avatars = new Map<string, string>();
  private closed = false;
  private refreshing?: Promise<void>;
  constructor(private options: Options) {
    this.store = new ComputerStore(options.root);
    this.tasks = new ComputerTasks(
      this.store,
      (turn) => options.run(turn),
      (peer, agent) =>
        !!this.routes && this.store.peers.get(peer)?.paused === false && this.local.some((a) => a.id === agent),
    );
  }
  start(routes: () => Endpoint) {
    this.routes = routes;
    clearInterval(this.timer);
    this.tick();
    this.timer = setInterval(() => this.tick(), 5000);
    this.timer.unref();
  }
  stop() {
    this.routes = undefined;
    if (this.phoneOnline.size) {
      this.phoneOnline.clear();
      if (!this.closed) this.options.changed?.();
    }
    clearInterval(this.timer);
    this.pending = undefined;
    this.options.addresses?.clear();
    this.discovery?.abort();
    this.discovery = undefined;
    this.retry.clear();
    this.connectionIssues.clear();
    for (const controller of this.dialing.values()) controller.abort();
    this.dialing.clear();
    for (const peer of this.store.peers.values()) this.disconnect(peer.id);
  }
  close() {
    this.closed = true;
    this.stop();
    this.store.close();
  }
  private refresh() {
    return (this.refreshing ??= this.options
      .local()
      .then((items) => {
        this.avatars.clear();
        this.local = items.map(({ avatar, ...item }) => {
          if (!avatar) return item;
          const avatarHash = sha(avatar);
          this.avatars.set(avatarHash, avatar);
          return { ...item, avatarHash };
        });
      })
      .catch(() => {
        this.local = [];
      })
      .finally(() => {
        this.refreshing = undefined;
      }));
  }
  private tick() {
    if (!this.routes || this.closed) return;
    // Keep the directory current even if the settings window is never opened.
    try {
      this.syncPhones();
    } catch {
      /* Preserve pairings while settings are unavailable. */
    }
    if (this.pending && Date.now() >= this.pending.expires) this.pending = undefined;
    const { remote, fingerprint } = this.routes();
    const peers = [...this.store.peers.values()].filter((p) => !p.phone);
    this.options.addresses?.sync(
      remote,
      fingerprint,
      peers.filter((p) => !p.paused).map((p) => p.hash),
    );
    for (const [id, link] of this.connections) {
      if (link.health.expired || (!link.health.online && Date.now() - link.opened >= 15_000)) {
        this.connectionIssues.set(id, '对方未响应双向连接检查，正在重新连接。');
        this.disconnect(id);
      } else link.health.tick();
    }
    if (this.connections.size) void this.refresh().then(() => this.broadcast());
    if (this.discovery) return;
    const due = peers.filter((peer) => this.canReconnect(peer) && Date.now() >= (this.retry.get(peer.id) ?? 0));
    if (due.length) void this.reconnect(due);
  }
  private canReconnect(peer: Pair) {
    if (!peer.dial || peer.paused || this.store.peers.get(peer.id) !== peer || this.dialing.has(peer.id))
      return false;
    const link = this.connections.get(peer.id);
    return !link || (!!this.options.discover && link.health.online && link.route === 'remote' && this.idle(peer.id, link));
  }
  private idle(id: string, link: Connection) {
    return !link.pending.size && !link.scheduleRequests.size && !link.wire.sending && !this.tasks.busyWith(id);
  }
  private async reconnect(peers: Pair[]) {
    let hints: Map<string, LanHint> | undefined;
    if (this.options.discover) {
      const scan = (this.discovery = new AbortController());
      const known = new Set(peers.map((peer) => peer.dial!.address.fingerprint));
      hints = await this.options.discover(known, scan.signal).catch(() => undefined);
      if (scan.signal.aborted) return;
      this.discovery = undefined;
    }
    for (const peer of peers) {
      if (!this.canReconnect(peer)) continue;
      this.retry.set(peer.id, Date.now() + 15000);
      const hint = hints?.get(peer.dial!.address.fingerprint);
      if (this.connections.has(peer.id) && !hint) continue;
      void this.dial(peer, '', hint).catch(() => undefined);
    }
  }
  private broadcast() {
    for (const [id, link] of this.connections) {
      const peer = this.store.peers.get(id)!;
      this.tasks.revoke(id, peer.agents);
      const packet: Packet = {
        type: 'catalog',
        name: this.options.name(),
        agents: this.local,
        address: this.routes?.(),
        // Only respond to a new SSH client. A legacy peer rejects unknown catalog fields.
        ...(!link.outbound && link.schedules && { schedules: true as const }),
      };
      const signature = JSON.stringify(packet);
      if (signature === link.catalog) continue;
      try {
        link.wire.send(packet);
        link.catalog = signature;
      } catch {
        this.disconnect(id);
      }
    }
  }
  // Single use enrollment secret and a separate persistent token chosen by the joining PC.
  // Re-check on channel open so concurrent handshakes cannot reuse an invitation.
  authorize(password: string) {
    if (!this.routes || this.closed) return;
    const token = password.slice(-64),
      code = password.slice(0, -64);
    if (!mobileToken.safeParse(token).success || (code && !mobileToken.safeParse(code).success)) return;
    const hash = sha(token);
    const lookup = () => [...this.store.peers.values()].find((p) => !p.phone && p.hash === hash);
    // A new invitation can repair a stale route for an existing token. It
    // cannot unpause a device or allocate a second identity for the same token.
    const valid = () => {
      const peer = lookup();
      return this.pending && this.pending.expires > Date.now() &&
        timingSafeEqual(Buffer.from(this.pending.code), Buffer.from(code)) &&
        (peer ? !peer.paused : this.pcCount() < 16);
    };
    if (code ? !valid() : lookup()?.paused !== false) return;
    return (stream: Duplex, route: Route, heartbeat = false, schedules = false) => {
      if (!this.routes || (route === 'remote' && !this.options.allowRemote())) throw Error();
      let peer = lookup();
      if (code) {
        if (!valid()) throw Error();
        this.pending = undefined;
      }
      if (!peer && code) {
        peer = {
          id: randomUUID(),
          name: '新电脑',
          hash,
          agents: [],
          paused: false,
          encrypted: this.options.encrypt(token),
        };
        this.store.save(peer);
      }
      if (!peer || peer.paused) throw Error();
      this.attach(peer, stream, route, false, heartbeat, schedules);
    };
  }
  private async dial(peer: Pair, code = '', hint?: LanHint, replacement?: Endpoint) {
    if (!peer.dial || !this.routes) throw Error('连接服务未启动。');
    const controller = new AbortController();
    this.dialing.set(peer.id, controller);
    try {
      const password = code + this.options.decrypt(peer.dial.encrypted);
      const { stream, route } = await dialComputer(
        replacement ?? peer.dial.address,
        password,
        controller.signal,
        !this.connections.has(peer.id) && this.options.allowRemote(),
        hint,
      );
      if (
        controller.signal.aborted ||
        this.closed ||
        !this.routes ||
        peer.paused ||
        (route === 'remote' && !this.options.allowRemote())
      ) {
        stream.destroy();
        throw Error('连接已取消。');
      }
      // Commit a refreshed address only after the pinned SSH handshake.
      if (replacement) peer.dial.address = replacement;
      if (code) this.store.save(peer);
      this.attach(peer, stream, route, true);
      const link = this.connections.get(peer.id);
      if (!link || !await link.health.ready) {
        if (!this.connections.get(peer.id)?.health.online) throw new ConnectionFailure('未能确认双向连接，正在重连。');
      }
    } catch (error) {
      if (!controller.signal.aborted && !this.connections.has(peer.id) && this.store.peers.get(peer.id) === peer) {
        this.connectionIssues.set(peer.id, error instanceof ConnectionFailure ? error.message : '无法建立连接，请检查配对状态。');
      }
      throw error;
    } finally {
      if (this.dialing.get(peer.id) === controller) this.dialing.delete(peer.id);
    }
  }
  private attach(peer: Pair, stream: Duplex, route: Route, outbound: boolean, heartbeat = false, schedules = false) {
    const id = peer.id;
    // Both PCs can reconnect. Simultaneous dials must select the same physical stream.
    const current = this.connections.get(id);
    if (current && !current.health.expired && peer.dial && this.routes) {
      const preferOutbound = this.routes().fingerprint < peer.dial.address.fingerprint;
      const replace =
        current.route === route
          ? current.outbound !== preferOutbound && current.outbound !== outbound
          : route === 'lan' && this.idle(id, current);
      if (!replace) {
        stream.destroy();
        return;
      }
    }
    this.disconnect(id);
    this.retry.delete(id);
    this.connectionIssues.delete(id);
    const wire = new ComputerWire(
      stream,
      (packet, files) => {
        const link = this.connections.get(id);
        if (link?.wire !== wire) return;
        if (packet.type === 'ping') link.health.ping(packet.id);
        else if (packet.type === 'pong') {
          const wasOnline = link.health.online;
          link.health.pong(packet.id);
          if (!wasOnline && link.health.online) this.options.changed?.();
        } else if (packet.type === 'catalog') {
          if (link.outbound) link.schedules = !!packet.schedules;
          link.health.receivedCatalog();
          if (packet.address && !peer.dial && peer.encrypted) {
            peer.dial = { address: packet.address, encrypted: peer.encrypted };
            delete peer.encrypted;
          }
          if (packet.address && peer.dial && peer.dial.address.fingerprint === packet.address.fingerprint)
            peer.dial.address = packet.address;
          peer.name = packet.name;
          peer.agents = packet.agents;
          this.store.save(peer);
          this.tasks.revoke(id, peer.agents);
          for (const hash of new Set(peer.agents.flatMap((a) => (a.avatarHash ? [a.avatarHash] : [])))) {
            if (!this.store.avatar(id, hash)) wire.send({ type: 'avatar.get', hash });
          }
          this.options.changed?.();
        } else if (packet.type === 'schedule') {
          let result: ScheduleResult;
          try {
            if (!link.schedules || !this.options.schedule || peer.paused || !this.local.some(a => a.id === packet.target))
              throw Error('远端伙伴不可用，请刷新通讯录。');
            result = { schedule: this.options.schedule(packet.target, packet.command) };
          } catch (error) {
            result = { error: error instanceof Error && error.message ? error.message.slice(0, 240) : '无法处理日程。' };
          }
          wire.send({ type: 'schedule.result', id: packet.id, result });
        } else if (packet.type === 'schedule.result') {
          link.scheduleRequests.get(packet.id)?.(packet.result);
        } else if (packet.type === 'avatar.get') {
          const data = this.avatars.get(packet.hash);
          if (data) wire.send({ type: 'avatar', hash: packet.hash, data });
        } else if (packet.type === 'avatar') {
          if (sha(packet.data) === packet.hash && peer.agents.some((a) => a.avatarHash === packet.hash)) {
            this.store.cacheAvatar(id, packet.hash, packet.data);
            this.options.changed?.();
          }
        } else if (packet.type === 'note') {
          this.store.receiveNote(id, peer.name, packet.id, packet.content, files);
          this.options.changed?.();
          wire.send({ type: 'received', id: packet.id });
        } else if (packet.type === 'received') {
          const receipt = link.pending.get(packet.id);
          if (receipt) {
            clearTimeout(receipt.timer);
            link.pending.delete(packet.id);
            receipt.receipt?.(true);
          }
        } else this.tasks.receive(id, wire, this.local, packet, files);
      },
      () => {
        if (this.connections.get(id)?.wire === wire) this.disconnect(id);
      },
    );
    const health = new ComputerLiveness(wire, heartbeat);
    this.connections.set(id, { wire, route, outbound, health, opened: Date.now(), pending: new Map(),
      schedules: schedules && !!this.options.schedule, scheduleRequests: new Map() });
    health.tick();
    this.options.changed?.();
    this.tick();
  }
  private disconnect(id: string) {
    const link = this.connections.get(id);
    if (link) this.retry.delete(id);
    this.connections.delete(id);
    link?.health.close();
    this.tasks.disconnect(id);
    link?.scheduleRequests.forEach(finish => finish({ error: '连接中断，请重新查询目标日程以确认结果。' }));
    if (link?.pending.size) {
      let unconfirmed = 0;
      for (const pending of link.pending.values()) {
        clearTimeout(pending.timer);
        if (pending.receipt) pending.receipt(false);
        else unconfirmed++;
      }
      link.pending.clear();
      if (unconfirmed) this.store.append(
        { peer: id, agent: DEVICE_CHAT, inbound: false },
        this.store.peers.get(id)!.name,
        'notice',
        '',
        '连接中断，仍有 ' + unconfirmed + ' 条消息未确认收件，请核对后再发送。',
      );
    }
    link?.wire.close();
    if (link && !this.closed) this.options.changed?.();
  }
  private pcCount() {
    return [...this.store.peers.values()].filter((p) => !p.phone).length;
  }
  syncPhones() {
    if (this.closed || !this.options.phones) return;
    const phones = this.options.phones();
    const online = new Set(phones.filter((p) => this.routes && p.connected).map((p) => p.id));
    const changed =
      this.phoneOnline.size !== online.size ||
      [...online].some((id) => !this.phoneOnline.has(id)) ||
      [...this.store.peers.values()].filter((p) => p.phone).length !== phones.length ||
      phones.some((p) => {
        const saved = this.store.peers.get(p.id);
        return !saved || saved.name !== p.name || saved.paused !== p.paused;
      });
    if (!changed) return;
    this.phoneOnline = online;
    for (const p of phones) {
      const saved = this.store.peers.get(p.id);
      if (!saved || (saved.phone && (saved.name !== p.name || saved.paused !== p.paused)))
        this.store.save({ id: p.id, name: p.name, phone: true, hash: '', agents: [], paused: p.paused });
    }
    for (const p of this.store.peers.values())
      if (p.phone && !phones.some((phone) => phone.id === p.id)) this.store.remove(p.id);
    this.options.changed?.();
  }
  phoneExchange(
    id: string,
    input: { content: string; files: Payload[] } | { file: string } | { before?: number },
  ) {
    this.syncPhones();
    const peer = this.store.peers.get(id);
    if (!peer?.phone || peer.paused || !this.routes) throw Error('设备已断开。');
    const room = { peer: id, agent: DEVICE_CHAT, inbound: false };
    if ('file' in input) {
      const file = this.store.file(input.file, id);
      if (!file) throw Error('未找到附件。');
      return { name: file.name, data: file.bytes.toString('base64') };
    }
    if ('content' in input) {
      this.store.append(room, peer.name, 'remote', peer.name, input.content, input.files);
      this.options.changed?.();
      return {};
    }
    return this.store.history(room, input.before);
  }
  remoteChanged() {
    if (!this.options.allowRemote()) {
      for (const [id, link] of this.connections) if (link.route === 'remote') this.disconnect(id);
    }
    this.tick();
    this.broadcast();
  }
  private snapshot(): ComputerState {
    const address = this.routes?.();
    return {
      name: this.options.name(),
      lan: !!address?.hosts.length,
      remote: !!address?.remote,
      running: !!address,
      expires: this.pending?.expires,
      invitationStale: !!this.pending && this.pending.remote !== address?.remote,
      peers: [...this.store.peers.values()].map(({ id, name, paused, agents, phone }) => ({
        id,
        name,
        paused,
        agents,
        phone,
        ...(!phone && !paused && address && !this.connections.get(id)?.health.online ? {
          connecting: this.dialing.has(id) || this.connections.has(id),
          connectionIssue: this.connectionIssues.get(id),
        } : {}),
        route: this.phoneOnline.has(id) ? 'online' : this.connections.get(id)?.health.online ? this.connections.get(id)?.route : undefined,
      })),
    };
  }
  directory() {
    return [...this.store.peers.values()].map((peer) => ({
      id: peer.id,
      name: peer.name,
      phone: !!peer.phone,
      paused: peer.paused,
      online: !peer.paused && (this.connections.get(peer.id)?.health.online || this.phoneOnline.has(peer.id)),
      agents: peer.agents.map((agent) => ({
        ...agent,
        avatar: agent.avatarHash ? this.store.avatar(peer.id, agent.avatarHash) : undefined,
      })),
    }));
  }
  // Older conversations are imported once. New agent turns already belong to
  // the native transcript and never need a second UI or attachment picker.
  inbox(after: number) {
    return this.store.inbox(after);
  }
  file(id: string, peer: string) {
    return this.store.file(id, peer);
  }
  async confirmOnline(id: string) {
    const link = this.connections.get(id);
    if (!link || !await link.health.confirm() || this.connections.get(id) !== link)
      throw Error('对方未确认连接，消息尚未发送。请等待重新连接。');
  }
  sendNote(id: string, content: string, files: Payload[], requestId: string = randomUUID(), mirrored = false,
    receipt?: (ok: boolean) => void) {
    const peer = this.store.peers.get(id);
    const link = this.connections.get(id);
    if (!peer || peer.paused || !this.routes || (!peer.phone && !link?.health.online)) throw Error('设备已断开，请连接后重试。');
    this.validate(content, files);
    if (
      peer.phone &&
      (files.length > PHONE_NOTE_COUNT || files.reduce((n, f) => n + f.bytes.length, 0) > PHONE_NOTE_LIMIT)
    )
      throw Error('手机互传每条消息最多 8 个文件，合计 16 MiB。');
    const room = { peer: id, agent: DEVICE_CHAT, inbound: false };
    this.store.append(room, peer.name, 'me', '', content, files, mirrored);
    if (peer.phone) this.options.notifyPhone?.(id);
    else if (link) {
      link.wire.send({ type: 'note', id: requestId, content }, files);
      const timer = setTimeout(() => {
        if (link.pending.delete(requestId)) {
          if (receipt) { receipt(false); return; }
          this.store.append(room, peer.name, 'notice', '', '尚未确认收件，请核对后再发。');
          this.options.changed?.();
        }
      }, files.length ? 120000 : 20_000);
      timer.unref();
      link.pending.set(requestId, { timer, receipt });
    }
  }
  private validate(content: string, files: Payload[]) {
    if (content.length > 64000 || (!content.trim() && !files.length)) throw Error('请检查消息长度。');
    if (files.length > FILE_COUNT || files.reduce((n, f) => n + f.bytes.length, 0) > FILE_LIMIT)
      throw Error('电脑互传每条消息最多 16 个文件，合计 64 MiB。');
    if (files.some((f) => !fileName.safeParse(f.name).success)) throw Error('请检查附件名称。');
  }
  async schedule(peerId: string, target: string, command: ScheduleCommand, signal: AbortSignal) {
    await this.confirmOnline(peerId);
    signal.throwIfAborted();
    const link = this.connections.get(peerId), peer = this.store.peers.get(peerId);
    if (!link || !peer || peer.paused || !peer.agents.some(agent => agent.id === target))
      throw Error('远端伙伴离线或已移除，请检查设备连接。');
    if (!link.schedules) throw Error('对方版本不支持跨设备日程，请更新对方的 WorldlineBox。');
    const id = randomUUID();
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
    let cancel: () => void;
    try {
      const result = await new Promise<ScheduleResult>((resolve, reject) => {
        cancel = () => reject(Error('日程请求中止或超时，请重新查询目标日程以确认结果。'));
        deadline.addEventListener('abort', cancel, { once: true });
        link.scheduleRequests.set(id, resolve);
        link.wire.send({ type: 'schedule', id, target, command });
      });
      if ('error' in result) throw Error(result.error);
      return result.schedule;
    } finally {
      link.scheduleRequests.delete(id);
      deadline.removeEventListener('abort', cancel!);
    }
  }
  async exchange(turn: ComputerTurn) {
    this.validate(turn.content, turn.files);
    const peer = this.store.peers.get(turn.peer);
    await this.confirmOnline(turn.peer);
    turn.signal.throwIfAborted();
    const wire = this.connections.get(turn.peer)?.wire;
    if (!peer || peer.paused || !wire || !peer.agents.some((a) => a.id === turn.agent))
      throw Error('远端伙伴离线或已移除，请检查设备连接。');
    // Announce a just-created sender before its first message.
    if (turn.sender && !this.local.some((a) => a.id === turn.sender)) {
      await this.refresh();
      this.broadcast();
    }
    const sender = turn.sender ? this.local.find((a) => a.id === turn.sender) : undefined;
    if (turn.sender && !sender) throw Error('发送伙伴不可用。');
    return this.tasks.ask(wire, turn, sender);
  }
  async request(input: ComputerRequest): Promise<ComputerResult> {
    if (this.closed) throw Error('连接服务已关闭。');
    this.syncPhones();
    let invitation: string | undefined;
    if (input.type === 'invite') {
      const address = this.routes?.();
      if (!address?.hosts.length && !address?.remote) throw Error('请先开启连接并等待网络就绪。');
      if (this.pcCount() >= 16) throw Error('最多配对 16 台电脑。');
      this.pending = { code: secret(), expires: Date.now() + 300000, remote: address.remote };
      invitation = makeInvite(address, this.pending.code, this.pending.expires);
    } else if (input.type === 'withdraw') this.pending = undefined;
    else if (input.type === 'join') {
      const { code, address } = parseInvite(input.invitation);
      if (address.fingerprint === this.routes?.().fingerprint) throw Error('不能连接本机。');
      const existing = [...this.store.peers.values()].find(p => !p.phone && p.dial?.address.fingerprint === address.fingerprint);
      if (existing) {
        if (existing.paused) throw Error('此电脑已暂停，请先恢复连接。');
        if (this.connections.has(existing.id)) throw Error('此电脑已连接，无需再次配对。');
        this.dialing.get(existing.id)?.abort();
        await this.dial(existing, code, undefined, address);
      } else {
        if (this.pcCount() >= 16) throw Error('最多配对 16 台电脑。');
        const token = secret();
        await this.dial(
          {
            id: randomUUID(),
            name: '新电脑',
            hash: sha(token),
            paused: false,
            agents: [],
            dial: { address, encrypted: this.options.encrypt(token) },
          },
          code,
        );
      }
    } else if ('peer' in input) {
      const peer = this.store.peers.get(input.peer);
      if (!peer) throw Error('电脑已移除。');
      if (peer.phone) throw Error('请从设备连接管理手机。');
      if (input.type === 'connect' && !this.connections.has(peer.id)) {
        if (peer.paused) throw Error('请先恢复连接。');
        if (!peer.dial) throw Error('尚未收到对方地址，请重新配对。');
        if (this.dialing.has(peer.id)) throw Error('正在连接，请稍候。');
        await this.dial(peer);
      }
      if (input.type === 'remove' || input.type === 'pause') {
        this.dialing.get(peer.id)?.abort();
        this.disconnect(peer.id);
        this.retry.delete(peer.id);
        this.connectionIssues.delete(peer.id);
        if (input.type === 'remove') this.store.remove(peer.id);
        else {
          peer.paused = input.paused;
          this.store.save(peer);
        }
        this.tick();
      }
      this.options.changed?.();
    }
    if (input.type === 'join' || (input.type === 'state' && this.pcCount() > 0 && !this.connections.size))
      await this.refresh();
    return { ok: true, state: this.snapshot(), invitation };
  }
}
