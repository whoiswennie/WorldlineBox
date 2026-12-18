import type { Duplex } from 'node:stream';
import { z } from 'zod';
import { agentId, DEVICE_CHAT, FILE_COUNT, FILE_LIMIT } from '../../shared/computer-link';
import { companionScheduleState, scheduleCommand } from '../../shared/companion-schedule';
import { mobileDeviceName, mobileToken } from '../../shared/mobile-access';
import { endpoint, sha } from './computer-transport';

export const fileName = z
  .string()
  .min(1)
  .max(240)
  .refine(
    (name) =>
      !/[\\/:*?"<>|\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name) &&
      !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/iu.test(name) &&
      !/[. ]$/u.test(name),
  );
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const agent = z.strictObject({
  id: agentId.refine((value) => value !== DEVICE_CHAT),
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[^\p{Cc}]+$/u),
  summary: z.string().max(800).optional(),
  work: z.string().max(180).optional(),
  avatarHash: digest.optional(),
});
const id = z.string().uuid();
const content = z.string().max(64000);
const packet = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('catalog'),
    name: mobileDeviceName,
    agents: z
      .array(agent)
      .max(512)
      .refine((rows) => new Set(rows.map((a) => a.id)).size === rows.length),
    address: endpoint.optional(),
    schedules: z.literal(true).optional(),
  }),
  z.strictObject({ type: z.literal('schedule'), id, target: agentId, command: scheduleCommand }),
  z.strictObject({ type: z.literal('schedule.result'), id, result: z.union([
    z.strictObject({ schedule: companionScheduleState }),
    z.strictObject({ error: z.string().min(1).max(240) }),
  ]) }),
  z.strictObject({ type: z.literal('avatar.get'), hash: digest }),
  z.strictObject({
    type: z.literal('avatar'),
    hash: digest,
    data: z
      .string()
      .max(150000)
      .regex(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/u),
  }),
  z.strictObject({
    type: z.literal('ask'),
    id,
    target: agentId,
    sender: agent.optional(),
    thread: digest.optional(),
    content,
    context: z
      .array(z.strictObject({ name: z.string().max(220), text: z.string().max(4000) }))
      .max(12)
      .optional(),
  }),
  z.strictObject({ type: z.literal('note'), id, content }),
  z.strictObject({ type: z.literal('received'), id }),
  z.strictObject({ type: z.literal('ping'), id }),
  z.strictObject({ type: z.literal('pong'), id }),
  z.strictObject({ type: z.literal('draft'), id, content }),
  z.strictObject({ type: z.literal('done'), id, content }),
  z.strictObject({ type: z.literal('failed'), id }),
  z.strictObject({ type: z.literal('stop'), id }),
]);
export type Packet = z.infer<typeof packet>;
export type Payload = { name: string; bytes: Buffer };
const header = z.strictObject({
  packet,
  files: z
    .array(
      z.strictObject({
        name: fileName,
        size: z.number().int().min(0).max(FILE_LIMIT),
        hash: mobileToken,
      }),
    )
    .max(FILE_COUNT),
});
const MAX_HEADER = 3 * 1024 * 1024;

// 4-byte BE JSON length + validated UTF-8 header + exact file bodies in manifest order.
// Parse incrementally across arbitrary SSH channel boundaries. No paths cross the wire.
export class ComputerWire {
  get sending() {
    return this.queued > 0;
  }
  private queued = 0;
  private ended = false;
  // Frames cannot interleave with an attachment. Only real byte progress,
  // not a nonempty queue, extends the response deadline during a transfer.
  lastFileProgress = 0;
  private writing = Promise.resolve();
  constructor(
    private stream: Duplex,
    receive: (packet: Packet, files: Payload[]) => void,
    private closed: () => void,
  ) {
    let needed = 4,
      size = 0,
      chunks: Buffer[] = [];
    let phase: 'length' | 'header' | 'files' = 'length';
    let pending: z.infer<typeof header>;
    function deliver(bytes: Buffer) {
      let offset = 0;
      const files = pending.files.map((file) => {
        const data = bytes.subarray(offset, offset + file.size);
        offset += file.size;
        if (sha(data) !== file.hash) throw Error('附件校验失败。');
        return { name: file.name, bytes: data };
      });
      phase = 'length';
      needed = 4;
      receive(pending.packet, files);
    }
    stream.once('close', () => this.finish());
    stream.on('error', () => this.close());
    stream.once('end', () => this.close());
    stream.on('data', (data: Buffer) => {
      if (this.ended) return;
      try {
        let cursor = 0;
        while (!this.ended && cursor < data.length) {
          if (phase === 'files') this.lastFileProgress = Date.now();
          const take = Math.min(needed - size, data.length - cursor);
          chunks.push(data.subarray(cursor, cursor + take));
          cursor += take;
          size += take;
          if (size < needed) break;
          const bytes = Buffer.concat(chunks, size);
          chunks = [];
          size = 0;
          if (phase === 'length') {
            needed = bytes.readUInt32BE();
            if (!needed || needed > MAX_HEADER) throw Error();
            phase = 'header';
          } else if (phase === 'header') {
            pending = header.parse(JSON.parse(bytes.toString('utf8')));
            needed = pending.files.reduce((n, f) => n + f.size, 0);
            if (
              needed > FILE_LIMIT ||
              (pending.files.length && !['ask', 'done', 'note'].includes(pending.packet.type))
            )
              throw Error();
            phase = 'files';
            if (!needed) deliver(Buffer.alloc(0));
          } else deliver(bytes);
        }
      } catch {
        this.close();
      }
    });
  }
  send(packet: Packet, files: Payload[] = []) {
    const json = Buffer.from(
      JSON.stringify(
        header.parse({
          packet,
          files: files.map((f) => ({ name: f.name, size: f.bytes.length, hash: sha(f.bytes) })),
        }),
      ),
    );
    const total = files.reduce((n, f) => n + f.bytes.length, 0);
    if (this.ended || this.stream.destroyed || total > FILE_LIMIT || json.length > MAX_HEADER || this.queued > 2 * FILE_LIMIT) {
      this.close();
      throw Error('连接中断或传输超过限制。');
    }
    const length = Buffer.alloc(4);
    length.writeUInt32BE(json.length);
    this.queued += json.length + total;
    this.writing = this.writing
      .then(async () => {
        for (const bytes of [length, json, ...files.map((f) => f.bytes)]) {
          for (let offset = 0; offset < bytes.length; offset += 65536) {
            if (this.ended || this.stream.destroyed) return;
            await new Promise<void>((resolve, reject) =>
              this.stream.write(bytes.subarray(offset, offset + 65536), (error) =>
                error ? reject(error) : resolve(),
              ),
            );
            if (bytes !== length && bytes !== json) this.lastFileProgress = Date.now();
          }
        }
        this.queued -= json.length + total;
      })
      .catch(() => this.close());
  }
  private finish() {
    if (this.ended) return;
    this.ended = true;
    this.closed();
  }
  close() {
    if (this.ended) return;
    // An SSH channel can wait indefinitely for a close acknowledgement.
    // Remove it from the live directory before asking the transport to close.
    this.finish();
    this.stream.destroy();
  }
}
