import sharp from 'sharp';
import { z } from 'zod';

export const cameraByteLimit = 300 * 1024;
export const cameraRef = z.strictObject({ session: z.string().uuid(), seq: z.number().int().positive().safe() });
export const cameraQuestion = cameraRef.extend({ jpeg: z.string().max(cameraByteLimit * 4 / 3).base64().optional() });

type Frame = { seq: number; time: number; jpeg: Buffer };
type Stream = { room: string; session: string; recent: Frame[] };
export type MobileCameraSample = { images: Buffer[]; intervalMs: number };

export async function validCameraJpeg(jpeg: Buffer) {
  if (!jpeg.length || jpeg.length > cameraByteLimit || jpeg.at(-2) !== 255 || jpeg.at(-1) !== 217) return false;
  try {
    const meta = await sharp(jpeg, { limitInputPixels: 1280 * 1280 }).metadata();
    return meta.format === 'jpeg' && meta.width <= 1280 && meta.height <= 1280;
  } catch { return false; }
}

// Only authenticated phones can write here. No route can read a stream back.
// A turn freezes its own samples so later camera movement cannot change a queued question.
export class MobileCameraWindow {
  private readonly streams = new Map<string, Stream>();
  private readonly stopped = new Map<string, number>();
  private key(device: string, session: string) { return device + '/' + session; }

  active(device: string, session: string) {
    return this.streams.get(device)?.session === session;
  }

  push(device: string, room: string, ref: z.infer<typeof cameraRef>, jpeg: Buffer, now = Date.now()) {
    const key = this.key(device, ref.session);
    if (this.stopped.has(key)) return false;
    let stream = this.streams.get(device);
    if (stream?.session !== ref.session) {
      if (stream) this.stop(device, stream.session);
      stream = { room, session: ref.session, recent: [] };
      this.streams.set(device, stream);
    }
    if (stream.room !== room || (stream.recent.at(-1)?.seq ?? 0) >= ref.seq) return false;
    stream.recent = stream.recent.filter(item => now - item.time <= 8000).slice(-7);
    stream.recent.push({ seq: ref.seq, time: now, jpeg });
    return true;
  }

  sample(device: string, room: string, ref: z.infer<typeof cameraRef>, now = Date.now()): MobileCameraSample | undefined {
    const stream = this.streams.get(device);
    if (stream?.session !== ref.session || stream.room !== room) return;
    const current = stream.recent.find(item => item.seq === ref.seq);
    if (!current || now - current.time > 8000) return;
    const previous = stream.recent.findLast(item => current.time - item.time >= 700 && current.time - item.time <= 3000);
    return previous ? { images: [previous.jpeg, current.jpeg], intervalMs: current.time - previous.time }
      : { images: [current.jpeg], intervalMs: 0 };
  }

  stop(device: string, session = this.streams.get(device)?.session) {
    if (!session) return;
    if (this.streams.get(device)?.session === session) this.streams.delete(device);
    // A DELETE may overtake an outstanding upload on a different route.
    this.stopped.set(this.key(device, session), Date.now());
    if (this.stopped.size > 512) this.stopped.delete(this.stopped.keys().next().value!);
  }

  prune(now = Date.now()) {
    for (const [device, stream] of this.streams) {
      stream.recent = stream.recent.filter(item => now - item.time <= 8000);
      if (!stream.recent.length) this.streams.delete(device);
    }
    for (const [key, time] of this.stopped) if (now - time > 60_000) this.stopped.delete(key);
  }

  clear() { this.streams.clear(); this.stopped.clear(); }
}
