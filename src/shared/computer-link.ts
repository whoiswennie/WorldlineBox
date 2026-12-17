import { z } from 'zod';

export const COMPUTER_CHANNEL = 'computer-link:request';
// PC frames carry binary bodies. Android's legacy JSON route uses base64.
export const FILE_LIMIT = 64 * 1024 * 1024;
export const FILE_COUNT = 16;
export const PHONE_NOTE_LIMIT = 16 * 1024 * 1024;
export const PHONE_NOTE_COUNT = 8;
export const DEVICE_CHAT = '@device';
export const agentId = z.string().min(1).max(160);
const uuid = z.string().uuid();
export const computerRequest = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('state') }),
  z.strictObject({ type: z.literal('invite') }),
  z.strictObject({ type: z.literal('withdraw') }),
  z.strictObject({ type: z.literal('join'), invitation: z.string().trim().min(1).max(4096) }),
  z.strictObject({ type: z.literal('remove'), peer: uuid }),
  z.strictObject({ type: z.literal('connect'), peer: uuid }),
  z.strictObject({ type: z.literal('pause'), peer: uuid, paused: z.boolean() }),
]);
export type ComputerRequest = z.infer<typeof computerRequest>;
export interface ComputerAgent {
  id: string;
  name: string;
  summary?: string;
  work?: string;
  avatarHash?: string;
}
export interface LinkedContact {
  peer: string;
  agent: string;
  device: string;
  phone: boolean;
  online: boolean;
  paused: boolean;
  available: boolean;
  label: string;
}
export interface ComputerPeer {
  id: string;
  name: string;
  paused: boolean;
  phone?: boolean;
  route?: 'lan' | 'remote' | 'online';
  connecting?: boolean;
  connectionIssue?: string;
  agents: ComputerAgent[];
}
export interface ComputerState {
  name: string;
  lan: boolean;
  remote: boolean;
  running: boolean;
  peers: ComputerPeer[];
  expires?: number;
  invitationStale?: boolean;
}
export interface ComputerFile {
  id: string;
  name: string;
  size: number;
}
export interface ComputerMessage {
  seq: number;
  at: number;
  side: 'me' | 'local' | 'remote' | 'notice';
  author: string;
  content: string;
  files: ComputerFile[];
  draft?: boolean;
}
export interface ComputerResult {
  ok: boolean;
  error?: string;
  state?: ComputerState;
  invitation?: string;
}
export interface ComputerApi {
  request(input: ComputerRequest): Promise<ComputerResult>;
}
