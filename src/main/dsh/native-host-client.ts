import type { DshTaskEvent } from '../../shared/dsh-tasks';
import type { BotBrainRequestMetrics } from '../../shared/companion-bot-context';
import type {BotNativeReplyOutput} from '../../shared/companion-bot';
import type {BotNativeContext} from '../../shared/companion-native-context';

export const NATIVE_HOST_PROTOCOL = 'worldlinebox-native-web-host-v1';
export interface NativeHostEvent extends Omit<DshTaskEvent, 'taskId'> {
  status?: 'succeeded' | 'failed' | 'cancelled';
  error?: string;
  reason?: { kind: string };
  nativeSessionId?: string;
  scope?: 'application' | 'system-input';
  nativeIntent?: 'plan' | 'reply';
  gatewayReview?: {
    kind: 'plan' | 'approval' | 'question'; question: string; details?: string;
    choices: {label: string; description?: string}[]; approve?: string; reject?: string;
  };
  nativeSequence?: number;
  nativeTurn?: number;
  nativeStep?: number;
  rootSequence?:number;
  outputs?:BotNativeReplyOutput[];
  peerResultsReceipt?: string;
  context?:BotNativeContext;
  /** App-owned main-brain observation; native workers do not synthesize this. */
  contextMetrics?: BotBrainRequestMetrics;
}

/** Authenticated loopback transport to a standard plugin in the actual Web Host. */
export class NativeHostClient {
  constructor(readonly port: number, private readonly token: string, readonly pid: number) {
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535 || !/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid native Host connection.');
  }
  private async response(endpoint: string, input?: unknown, signal?: AbortSignal): Promise<Response> {
    const response = await fetch(`http://127.0.0.1:${this.port}${endpoint}`, {
      method: input === undefined ? 'GET' : 'POST', signal,
      headers: { authorization: `Bearer ${this.token}`, ...(input === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(input === undefined ? {} : { body: JSON.stringify(input) }), redirect: 'error',
    });
    if (!response.ok) {
      const failure = await response.json().catch(() => ({})) as { error?: string };
      throw Object.assign(new Error(`${endpoint.split('?')[0]}: ${failure.error ?? `Native Web Host returned HTTP ${response.status}.`}`), { status: response.status });
    }
    return response;
  }
  async request<T>(endpoint: string, input?: unknown, signal?: AbortSignal, timeoutMs = 30000): Promise<T> {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) throw new RangeError('Native Host request deadline must be a positive timer duration.');
    const deadline = AbortSignal.timeout(timeoutMs);
    return (await this.response(endpoint, input, signal ? AbortSignal.any([signal, deadline]) : deadline)).json() as Promise<T>;
  }
  async health(signal?: AbortSignal): Promise<void> {
    const value = await this.request<{ protocol: string; pid: number }>('/health', undefined, signal);
    if (value.protocol !== NATIVE_HOST_PROTOCOL || value.pid !== this.pid) throw new Error('Native Web Host identity mismatch.');
  }
  /** Server pushes session events; a task never polls or creates another CLI. */
  async *events(sessionId: string, after: number, signal: AbortSignal, eventId?: string): AsyncGenerator<NativeHostEvent> {
    const query = new URLSearchParams({ after: String(after), ...(eventId && { eventId }) });
    yield* this.frames<NativeHostEvent>(`/sessions/${encodeURIComponent(sessionId)}/events?${query}`, signal);
  }
  async *contextEvents(sessionId: string, laneId: string, signal: AbortSignal): AsyncGenerator<BotNativeContext> {
    yield* this.frames<BotNativeContext>(`/bot/topic-context-events?${new URLSearchParams({ sessionId, laneId })}`, signal);
  }
  private async *frames<T>(endpoint: string, signal: AbortSignal): AsyncGenerator<T> {
    const response = await this.response(endpoint, undefined, signal);
    if (!response.body) throw new Error('Native Host event stream is unavailable.');
    const reader = response.body.getReader(), decoder = new TextDecoder(); let pending = '';
    // A quiet model or approval wait is healthy as long as the host still
    // sends heartbeat frames. Older bridge versions do not promise them.
    const heartbeats = response.headers.get('x-wlb-heartbeat') === '1';
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    try {
      while (true) {
        if (heartbeats) {
          watchdog = setTimeout(() => { void reader.cancel().catch(() => undefined); }, 60000);
          watchdog.unref();
        }
        const next = await reader.read();
        clearTimeout(watchdog);
        if (next.done) break;
        pending += decoder.decode(next.value, { stream: true });
        if (pending.length > 2 * 1024 * 1024) throw new Error('Native event exceeds its frame limit.');
        let boundary: number;
        while ((boundary = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, boundary); pending = pending.slice(boundary + 1);
          if (line) yield JSON.parse(line) as T;
        }
      }
      if (!signal.aborted) throw new Error('The native Web Host event stream disconnected.');
    } finally { clearTimeout(watchdog); await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  }
}
