#!/usr/bin/env node
// Standalone Node.js client. WLB_CONNECTION is the JSON copied from Settings.
// Only the configured URL and certificate are trusted, never a discovery hint.
import { createSocket } from 'node:dgram';
import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { networkInterfaces } from 'node:os';
import { createInterface } from 'node:readline';
import { readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { randomUUID } from 'node:crypto';

const [command, first, second, ...rest] = process.argv.slice(2);
const manifest = '/.well-known/worldlinebox-companions.json';
const print = value => process.stdout.write(JSON.stringify(value) + '\n');

function request(config, path, input) {
  const url = new URL(config.url);
  const secure = url.protocol === 'https:';
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      (secure ? !config.ca : url.protocol !== 'http:' || url.hostname !== '127.0.0.1'))
    throw Error('Expected loopback HTTP or HTTPS with a trusted gateway certificate');
  const data = input === undefined ? undefined : JSON.stringify(input);
  return new Promise((resolve, reject) => {
    const req = (secure ? https : http)(new URL(path, url), {
      method: data ? 'POST' : 'GET',
      ...(secure && { ca: config.ca, servername: 'wlb-companions.local' }),
      headers: {
        Accept: 'application/json, text/event-stream',
        ...(path !== manifest && { Authorization: 'Bearer ' + config.token }),
        ...(data && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }),
      },
      signal: AbortSignal.timeout(60000),
    }, res => {
      const chunks = [];
      res.on('error', reject);
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        try {
          const result = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
          if (res.statusCode >= 400) throw Error(result?.error?.message ?? result?.error ?? 'HTTP ' + res.statusCode);
          resolve(result);
        } catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}

// mDNS PTR query, requesting unicast responses on ephemeral ports.
// Return sender IPs only. TXT data is a hint and never drives authenticated I/O.
async function discover(config) {
  const local = request(config ?? { url: 'http://127.0.0.1:47838' }, manifest).catch(() => undefined);
  const service = Buffer.from('\x0b_wlb-agents\x04_tcp\x05local\x00', 'latin1');
  const query = Buffer.concat([Buffer.from([0,0,0,0,0,1,0,0,0,0,0,0]), service, Buffer.from([0,12,128,1])]);
  const hints = new Map();
  const sockets = [];
  for (const entry of Object.values(networkInterfaces()).flat()) {
    if (!entry || entry.family !== 'IPv4' || entry.internal) continue;
    const socket = createSocket('udp4');
    sockets.push(socket);
    socket.on('error', () => {});
    socket.on('message', (bytes, source) => {
      if (source.port !== 5353 || bytes.length > 9000 || !(bytes[2] & 128) || !bytes.includes(service)) return;
      const txt = bytes.toString('latin1');
      const port = Number(/port=(\d{1,5})/u.exec(txt)?.[1]);
      const fingerprint = /fingerprint=([a-f0-9]{64})/u.exec(txt)?.[1];
      if (port && port <= 65535 && fingerprint && hints.size < 64)
        hints.set(source.address + ':' + port, { url: 'https://' + source.address + ':' + port, fingerprint });
    });
    socket.bind(0, entry.address, () => {
      try {
        socket.setMulticastInterface(entry.address);
        socket.setMulticastTTL(1);
        socket.send(query, 5353, '224.0.0.251');
      } catch { /* Interface changed. */ }
    });
  }
  await new Promise(resolve => setTimeout(resolve, 1400));
  for (const socket of sockets) { try { socket.close(); } catch { /* unavailable */ } }
  return { gateway: await local, lanHints: [...hints.values()] };
}

async function main() {
  if (!command || ['--help', 'help', '-h'].includes(command)) {
    console.log('Set WLB_CONNECTION to the connection JSON from WorldlineBox. Commands:\n' +
      'discover | list | topics ID [QUERY] | history ID [TOPIC] [QUERY] | message ID SEQUENCE [OFFSET]\n' +
      'apps ID [enable|disable APP] | send ID TEXT [FILE ...] | follow ID TASK TEXT | resume ID TOPIC TEXT\n' +
      'task TASK [SECONDS] | pending [ID] | approval TASK APPROVAL approve|reject | answer TASK QUESTION TEXT | cancel TASK | file TASK FILE_ID OUTPUT | mcp\n' +
      'Use call OP with a JSON object on stdin for advanced options. Use schema for the complete API.');
    return;
  }
  const config = process.env.WLB_CONNECTION ? JSON.parse(process.env.WLB_CONNECTION) : undefined;
  if (command === 'discover') return print(await discover(config));
  if (!config?.token) throw Error('Set WLB_CONNECTION to your connection JSON');
  if (command === 'mcp') {
    const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
    for await (const line of lines) {
      let rpc;
      try { rpc = JSON.parse(line); } catch { continue; }
      void request(config, '/mcp', rpc).then(result => {
        if (result !== undefined) print(result);
      }).catch(error => {
        if (rpc?.id !== undefined) print({ jsonrpc: '2.0', id: rpc.id, error: { code: -32000, message: error.message } });
      });
    }
    return;
  }
  const call = (op, input) => request(config, '/v1/' + op, input);
  switch (command) {
    case 'schema': return print(await request(config, '/v1'));
    case 'list': return print(await request(config, '/v1/companions'));
    case 'topics': return print(await call('topics', { companionId: first, query: second }));
    case 'history': return print(await call('history', { companionId: first, topicId: second || undefined, query: rest[0] }));
    case 'message': return print(await call('message', { companionId: first, sequence: Number(second), offset: Number(rest[0] ?? 0) }));
    case 'apps': return print(await call('apps', { companionId: first, action: second, appId: rest[0] }));
    case 'pending': return print(await call('pending', { companionId: first }));
    case 'approval': {
      if (!['approve', 'reject'].includes(rest[0])) throw Error('Specify approve or reject');
      return print(await call('approval', { taskId: first, approvalId: second, approved: rest[0] === 'approve' }));
    }
    case 'resume': return print(await call('send', { companionId: first, topicId: second, content: rest[0], requestId: randomUUID() }));
    case 'send':
    case 'follow': {
      const following = command === 'follow';
      const files = following ? [] : await Promise.all(rest.map(async name => ({
        name: basename(name), base64: (await readFile(name)).toString('base64'),
      })));
      return print(await call('send', { companionId: first, content: following ? rest[0] : second,
        requestId: randomUUID(), ...(following && { afterTaskId: second }), ...(files.length && { files }) }));
    }
    case 'task': return print(await call('task', { taskId: first, waitSeconds: Number(second ?? 0) }));
    case 'answer': return print(await call('answer', { taskId: first, questionId: second, text: rest[0] }));
    case 'cancel': return print(await call('cancel', { taskId: first }));
    case 'file': {
      if (!rest[0]) throw Error('Specify a new output filename');
      const file = await call('file', { taskId: first, fileId: second });
      await writeFile(rest[0], Buffer.from(file.base64, 'base64'), { flag: 'wx', mode: 0o600 });
      return print({ saved: rest[0] });
    }
    case 'call': {
      if (!/^[a-z]+$/u.test(first)) throw Error('Invalid operation');
      const chunks = [];
      for await (const chunk of process.stdin) chunks.push(chunk);
      return print(await call(first, JSON.parse(Buffer.concat(chunks).toString())));
    }
    default: throw Error('Unknown command. Use --help');
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
