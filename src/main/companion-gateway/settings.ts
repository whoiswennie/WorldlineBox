import { generateKeyPairSync, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createSelfSignedCertificate, identityForHost, parsePrivateKey } from 'sshpk';
import { z } from 'zod';
import { gatewayPort, type GatewayRequest, type GatewayState } from '../../shared/companion-gateway';
import { type GatewayHost } from './actions';
import { listenGateway, type Authenticate, type Identity } from './server';
import lanMcp from './lan-mcp.cjs?raw';

const config = z.strictObject({
  port: gatewayPort, enabled: z.boolean(), lan: z.boolean(),
  identity: z.strictObject({ cert: z.string(), key: z.string() }).optional(),
  clients: z.array(z.strictObject({
    id: z.uuid(), name: z.string(), createdAt: z.string(), lastUsedAt: z.string().optional(), token: z.string().length(43),
  })),
});
type Config = z.infer<typeof config>;
type Listener = Awaited<ReturnType<typeof listenGateway>>;
interface Options extends GatewayHost {
  root: string;
  encrypt(text: string): Buffer;
  decrypt(bytes: Buffer): string;
  copy(text: string): void;
  report(error: unknown): void;
}

function identity(): Identity {
  const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'pem', type: 'sec1' }).toString();
  const cert = createSelfSignedCertificate(identityForHost('wlb-companions.local'), parsePrivateKey(key, 'pem'),
    { serial: randomBytes(16), purposes: ['serverAuth'] }).toBuffer('pem').toString();
  return { key, cert };
}

export class CompanionGateway {
  private data: Config = { enabled: false, lan: false, port: 47838, clients: [] };
  private readonly filename: string;
  private readonly sessions = new Map<string, AbortController>();
  private local?: Listener;
  private network?: Listener;
  private queue: Promise<unknown>;
  private closed = false;
  private error?: string;
  private unreadable = false;
  private checkpoint?: NodeJS.Timeout;

  constructor(private options: Options) {
    this.filename = path.join(options.root, 'companion-gateway.bin');
    this.queue = this.initialize().catch(error => {
      this.error = this.unreadable ? 'storage' : 'listen';
      options.report(error);
    });
  }

  private async initialize() {
    try {
      this.data = config.parse(JSON.parse(this.options.decrypt(readFileSync(this.filename))));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      this.unreadable = true;
      throw error;
    }
    await this.apply(this.data);
  }

  private save(next: Config) {
    const bytes = this.options.encrypt(JSON.stringify(next));
    writeFileSync(this.filename + '.tmp', bytes, { mode: 0o600 });
    renameSync(this.filename + '.tmp', this.filename);
    this.data = next;
    clearTimeout(this.checkpoint);
    this.checkpoint = undefined;
  }

  private saveUsage = () => {
    this.checkpoint = undefined;
    try { this.save(this.data); } catch (error) { this.options.report(error); }
  };

  // A credential is valid until explicitly removed. Connection lifetimes and
  // usage timestamps never determine token validity.
  private authenticate: Authenticate = header => {
    if (!header?.startsWith('Bearer ') || this.closed) return;
    const value = Buffer.from(header.slice(7));
    const found = this.data.clients.find(item => {
      const key = Buffer.from(item.token);
      return value.length === key.length && timingSafeEqual(value, key);
    });
    if (!found) return;
    found.lastUsedAt = new Date().toISOString();
    this.checkpoint ??= setTimeout(this.saveUsage, 30_000).unref();
    const controller = this.sessions.get(found.id) ?? new AbortController();
    this.sessions.set(found.id, controller);
    return { id: found.id, name: found.name, signal: controller.signal };
  };

  private state(): GatewayState {
    return {
      running: !!this.local, enabled: this.data.enabled, port: this.data.port, lan: this.data.lan,
      endpoints: [...(this.local?.endpoints ?? []), ...(this.network?.endpoints ?? [])],
      discovery: this.network?.discovery, error: this.error,
      clients: this.data.clients.map(({ id, name, createdAt, lastUsedAt }) => ({ id, name, createdAt, lastUsedAt })),
    };
  }

  // Acquire changed ports before replacing the last working configuration.
  private async apply(next: Config) {
    const reuse = next.port === this.data.port;
    let local = reuse && next.enabled ? this.local : undefined;
    let network = reuse && next.enabled && next.lan ? this.network : undefined;
    try {
      if (next.enabled) {
        local ??= await listenGateway(this.options, this.authenticate, next.port);
        if (next.lan && !network) {
          next.identity ??= identity();
          network = await listenGateway(this.options, this.authenticate, next.port + 1, next.identity);
        }
      }
      if (this.closed) throw Error('Gateway closed');
      if (next !== this.data) this.save(next);
    } catch (error) {
      if (network !== this.network) network?.close();
      if (local !== this.local) local?.close();
      throw error;
    }
    if (this.network !== network) this.network?.close();
    if (this.local !== local) this.local?.close();
    this.network = network;
    this.local = local;
    this.error = undefined;
  }

  private async change(input: Exclude<GatewayRequest, { type: 'export' }>) {
    if (input.type === 'state') return;
    if (this.unreadable || this.closed) throw Error('Gateway unavailable');
    if (input.type === 'configure') {
      await this.apply({ ...this.data, enabled: input.enabled, lan: input.lan, port: input.port });
    } else if (input.type === 'rename') {
      this.save({ ...this.data, clients: this.data.clients.map(client => client.id === input.id ? { ...client, name: input.name } : client) });
    } else if (input.type === 'revoke') {
      this.save({ ...this.data, clients: this.data.clients.filter(client => client.id !== input.id) });
      this.sessions.get(input.id)?.abort();
      this.sessions.delete(input.id);
    } else {
      if (!this.state().endpoints.includes(input.endpoint)) throw Error('Address unavailable');
      let client;
      if (input.type === 'generate') {
        const id = randomUUID();
        client = { id, name: 'MCP · ' + id.slice(0, 8), createdAt: new Date().toISOString(), token: randomBytes(32).toString('base64url') };
        this.save({ ...this.data, clients: [client, ...this.data.clients] });
      } else {
        client = this.data.clients.find(item => item.id === input.id);
      }
      if (!client) throw Error('Authorization unavailable');
      const lan = input.endpoint.startsWith('https:');
      const connection = { url: input.endpoint, token: client.token, ...(lan && { ca: this.data.identity!.cert }) };
      const mcp = lan
        ? { command: 'node', args: ['-e', lanMcp], env: { WLB_CONNECTION: JSON.stringify(connection) } }
        : { type: 'streamable-http', url: input.endpoint + '/mcp', headers: { Authorization: 'Bearer ' + client.token } };
      this.options.copy(JSON.stringify(input.type === 'copy' && input.format === 'connection' ? connection
        : { mcpServers: { 'worldlinebox-companions': mcp } }, null, 2));
    }
  }

  request(input: Exclude<GatewayRequest, { type: 'export' }>) {
    const result = this.queue.then(async () => {
      try {
        await this.change(input);
        return { state: this.state() };
      } catch (error) {
        this.options.report(error);
        const code = (error as NodeJS.ErrnoException).code;
        return { state: this.state(), error: code === 'EADDRINUSE' ? 'port' : 'failed' };
      }
    });
    this.queue = result;
    return result;
  }

  close() {
    this.closed = true;
    if (this.checkpoint) {
      clearTimeout(this.checkpoint);
      this.saveUsage();
    }
    for (const session of this.sessions.values()) session.abort();
    this.network?.close();
    this.local?.close();
  }
}
