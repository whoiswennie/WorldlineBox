import { createServer } from 'node:http';
import { once } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { NativeHostClient } from '../../src/main/dsh/native-host-client';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('keeps a quiet approval alive on heartbeats and releases the stream if the bridge stops responding', async () => {
  vi.useFakeTimers();
  try {
    const data = new TransformStream<Uint8Array, Uint8Array>();
    const writer = data.writable.getWriter(), encode = new TextEncoder();
    const fetch = vi.fn(async () => new Response(data.readable, { headers: { 'x-wlb-heartbeat':'1' } }));
    vi.stubGlobal('fetch',fetch);
    const client = new NativeHostClient(12345,'a'.repeat(64),1);
    const stream = client.events('session',3,new AbortController().signal,'turn');
    const waiting = stream.next();
    for (let n=0; n<5; n++) {
      await vi.advanceTimersByTimeAsync(15000);
      await writer.write(encode.encode('\n'));
    }
    await writer.write(encode.encode('{"type":"approval_required","eventId":"turn"}\n'));
    expect((await waiting).value).toMatchObject({type:'approval_required',eventId:'turn'});
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('after=3&eventId=turn'), expect.anything());
    const disconnected = expect(stream.next()).rejects.toThrow('disconnected');
    await vi.advanceTimersByTimeAsync(61000);
    await disconnected;
  } finally { vi.useRealTimers(); }
});

it('bounds Host requests even with an existing task signal while honoring the operation deadline', async () => {
  const server = createServer((_request, response) => {
    setTimeout(() => { if (!response.destroyed) { response.writeHead(200, { 'content-type': 'application/json' }); response.end('{"ready":true}'); } }, 60);
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No protocol fixture port.');
  const client = new NativeHostClient(address.port, 'f'.repeat(64), 1);
  try {
    const caller = new AbortController();
    await expect(client.request('/bounded', {}, caller.signal, 10)).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(caller.signal.aborted).toBe(false);
    await expect(client.request('/longer-operation', {}, caller.signal, 1000)).resolves.toEqual({ ready: true });
    const stopped = new AbortController();
    const request = client.request('/cancelled', {}, stopped.signal, 1000);
    const reason = new Error('User stopped this operation.'); stopped.abort(reason);
    await expect(request).rejects.toBe(reason);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});
