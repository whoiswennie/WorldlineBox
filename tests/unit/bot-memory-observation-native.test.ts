import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import type { BotTaskSql } from '../../src/main/companion-bot/store';
import { expect, it } from 'vitest';
import { BotMemoryService, type BotMemoryOptions } from '../../src/main/companion-bot/memory-service';

const packageRoot = path.resolve('.tools/bot-memory-release/vcp-memory');
const nodePath = process.env.WORLDLINEBOX_BOT_NODE ?? path.resolve('resources/portable-tools/win32-x64/node/node.exe');
const Database = BetterSqlite3 as new (filename: string, options?: { readonly: boolean }) => BotTaskSql & { close(): void };

it.skipIf(!existsSync(nodePath) || !existsSync(path.join(packageRoot, 'lib/client.cjs')))(
  'isolates real VCP diary planning and removes attributable legacy inputs without changing ordinary OneRing chat or authored notes',
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'vcp-observation-protocol-'));
    const queries: string[] = [];
    const server = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      if (!req.url?.endsWith('/v1/embeddings')) {
        res.writeHead(404).end();
        return;
      }
      queries.push(body);
      const input = JSON.parse(body).input,
        rows = Array.isArray(input) ? input : [input];
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          model: 'test',
          data: rows.map((_, index) => ({
            index,
            object: 'embedding',
            embedding: Array.from({ length: 64 }, (_, i) => (i === 0 ? 1 : 0.01)),
          })),
        })
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('Local test server unavailable');
    const base = 'http://127.0.0.1:' + address.port;
    const options: BotMemoryOptions = {
      root,
      runtime: async () => ({ nodePath, packageRoot }),
      requestTimeoutMs: 60000,
      embedding: async () => ({
        baseUrl: base + '/document',
        queryBaseUrl: base + '/query',
        apiKey: 'test',
        model: 'test',
        dimension: 64,
        modelSignature: 'test64',
      }),
      chat: async () => ({ baseUrl: base, apiKey: 'test', model: 'test' }),
    };
    const scope = { companionId: 'reader', conversationId: 'private-study', securityDomainId: 'private-study' };
    const home = path.join(
      root,
      createHash('sha256')
        .update(JSON.stringify([scope.companionId, scope.securityDomainId]))
        .digest('hex')
    );
    const adapter = path.join(home, 'bot-adapter.sqlite'),
      ring = path.join(home, 'runtime', 'Plugin', 'OneRing', 'data', 'reader.db');
    const readChat = () => {
      const db = new Database(ring, { readonly: true });
      try {
        return db.prepare('SELECT role,content FROM messages ORDER BY id').all();
      } finally {
        db.close();
      }
    };
    const batch = randomUUID(),
      requestId = 'presence-diary-' + batch + '-0',
      oldId = 'presence-diary-' + randomUUID() + '-0';
    const raw = 'SECRET-ASR-raw-' + randomUUID(),
      oldRaw = 'LEGACY-raw-' + randomUUID(),
      draft = 'safe-diary-' + randomUUID(),
      searchCue = 'query-' + randomUUID();
    let service = new BotMemoryService(options);
    try {
      await service.remember(scope, { content: '经整理的旧日记，记得蓝色的纸。', sourceEventId: 'curated-note', waitForIndex: true });
      const ordinary = await service.prepareTurn({
        scope,
        requestId: 'ordinary-chat',
        messages: [{ id: 'original', role: 'user', senderId: 'user', content: 'ordinary-original', timestamp: Date.now() }],
      });
      const before = readChat();
      expect(JSON.stringify(before)).toContain('ordinary-original');
      const ledger = new Database(adapter);
      try {
        ledger
          .prepare("INSERT INTO tombstones(kind,id,created_at) VALUES('event',?,?)")
          .run('withdrawn-event', new Date().toISOString());
      } finally {
        ledger.close();
      }
      const inputs = {
        scope,
        requestId,
        observationSourceIds: ['transcript-ref', 'withdrawn-event'],
        messages: [{ id: batch, role: 'user' as const, senderId: 'presence-journal', content: raw, timestamp: Date.now() }],
      };
      await expect(
        service.prepareTurn({ ...inputs, messages: [...inputs.messages, { ...inputs.messages[0]!, id: 'other' }] })
      ).rejects.toThrow();
      const prepared = await service.prepareTurn(inputs);
      expect(prepared).toMatchObject({
        observationOnly: true,
        messages: [],
        events: [],
        metadata: {},
        sourceMessageIds: [batch, 'transcript-ref'],
      });
      expect(prepared.nativeContext).toContain('蓝色的纸');
      expect(JSON.stringify(prepared)).not.toContain(raw);
      expect(queries.join('\n')).not.toContain(raw);
      for (let i = 0; i < 2; i++)
        await expect(service.readScoped(scope, 'memory_search', { query: searchCue }, undefined, true)).resolves.toMatchObject({
          available: true,
        });
      expect(queries.filter((body) => body.includes(searchCue))).toHaveLength(2);
      expect(await service.resumePrepared({ scope, requestId, observationOnly: true })).toEqual(prepared);
      expect(await service.recallDetails({ scope, requestId })).toHaveProperty('citations');
      expect(readChat()).toEqual(before);
      await expect(service.finishTurn(prepared, draft)).resolves.toMatchObject({ recorded: false, observationOnly: true });
      expect(readChat()).toEqual(before);
      await service.close();

      // Reproduce an interrupted old preparation, including SQLite pages for its native
      // OneRing user row and preview. The independently sourced ordinary request remains open.
      const db = new Database(adapter),
        notes = new Database(ring);
      const tagged = '[原始发言者 {"id":"presence-system-audio","name":"电脑音轨自动转写（说话者未知）"}]\n录像 ' + oldRaw;
      try {
        db.prepare("DELETE FROM metadata WHERE key='presence-observation-isolation-v1'").run();
        db.prepare('INSERT INTO requests(id,prepared) VALUES(?,?)').run(
          oldId,
          JSON.stringify({ messages: [{ role: 'user', content: oldRaw }], metadata: {} })
        );
        const inserted = notes
          .prepare(
            "INSERT INTO messages(agentName,role,senderName,frontendSource,content,timestamp) VALUES('reader','user','用户','WorldlineBox',?,?)"
          )
          .run(tagged, new Date().toISOString());
        notes
          .prepare(
            `INSERT INTO oneRingPostSnapshots(agentName,frontendSource,postIndex,dbId,role,contentHash,contentPreview,updatedAt)
          VALUES('reader','WorldlineBox',98765,?,'user','old',?,?)`
          )
          .run(inserted.lastInsertRowid, tagged.replace('\n', ' '), new Date().toISOString());
      } finally {
        db.close();
        notes.close();
      }
      service = new BotMemoryService(options);
      expect((await service.list(scope)).map((n) => n.sourceEventId)).toEqual(['curated-note']);
      expect(readChat()).toEqual(before);
      await expect(service.resumePrepared({ scope, requestId: oldId, observationOnly: true })).rejects.toMatchObject({
        code: 'MEMORY_PREPARED_MISSING',
      });
      expect(await service.resumePrepared({ scope, requestId: 'ordinary-chat' })).toEqual(ordinary);
      expect(readChat()).toEqual(before);
      await service.close();
      for (const name of await readdir(home, { recursive: true })) {
        if (!/\.(?:sqlite\d*|db)(?:-wal)?$|(?:^|[/\\])(?:dailynote|sessions|memo)[/\\].*\.(?:txt|md|json)$/iu.test(name)) continue;
        const bytes = await readFile(path.join(home, name));
        for (const marker of [raw, oldRaw, draft, searchCue]) expect(bytes.includes(Buffer.from(marker)), name).toBe(false);
      }
    } finally {
      await service.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  },
  120000
);
