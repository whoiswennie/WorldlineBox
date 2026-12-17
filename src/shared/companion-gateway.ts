import { z } from 'zod';

export const COMPANION_GATEWAY_CHANNEL = 'companion-gateway:settings';
export const gatewayPort = z.number().int().min(1024).max(65534);
export const gatewayRequest = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('state') }),
  z.strictObject({ type: z.literal('configure'), enabled: z.boolean(), lan: z.boolean(), port: gatewayPort }),
  z.strictObject({ type: z.literal('generate'), endpoint: z.string().max(256) }),
  z.strictObject({ type: z.literal('rename'), id: z.uuid(), name: z.string().trim().min(1).max(60).regex(/^[^\p{Cc}]+$/u) }),
  z.strictObject({ type: z.literal('revoke'), id: z.uuid() }),
  z.strictObject({ type: z.literal('copy'), id: z.uuid(), format: z.enum(['mcp', 'connection']), endpoint: z.string().max(256) }),
  z.strictObject({ type: z.literal('export') }),
]);
export type GatewayRequest = z.infer<typeof gatewayRequest>;
export interface GatewayState {
  enabled: boolean;
  running: boolean;
  port: number;
  lan: boolean;
  endpoints: string[];
  discovery?: 'publishing' | 'published' | 'unavailable';
  clients: { id: string; name: string; createdAt: string; lastUsedAt?: string }[];
  error?: string;
}
export interface CompanionGatewayApi {
  request(input: GatewayRequest): Promise<{ state?: GatewayState; error?: string; cancelled?: boolean }>;
}
