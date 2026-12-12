import { once } from 'node:events';
import { createServer } from 'node:http';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { BotDshAbortAcknowledgedError, BotDshBrain } from '../../src/main/companion-bot/dsh-brain';
import { createBotNativeHost } from '../fixtures/bot-native-host';

// Only inference is scripted. DSH creates a real resident child, cancels
// the outstanding model request and must admit a new child in the same topic.
it.runIf(!!process.env.WORLDLINEBOX_BOT_DSH_PROGRAM)(
  'stops a native child without permanently closing the parent’s delegation scope',
  async () => {
    const native = await createBotNativeHost(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM!);
    let brain: BotDshBrain | undefined;
    let pending = false,
      aborted = false,
      resumed = false;
    const dispatched = new Set<string>();
    const server = createServer(async (request, response) => {
      let raw = '';
      for await (const chunk of request) raw += chunk;
      const wire = JSON.parse(raw);
      const input = JSON.stringify(wire.messages.filter((message: { role: string }) => message.role === 'user'));
      const second = input.includes('PARENT_SECOND');
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      if (input.includes('CHILD_PENDING') && !second) {
        response.once('close', () => {
          aborted = true;
        });
        response.flushHeaders();
        pending = true;
        return;
      }
      const child = input.includes('CHILD_FINISH');
      if (child) resumed = true;
      const prompt = second ? 'CHILD_FINISH' : 'CHILD_PENDING';
      const spawn = !child && !dispatched.has(prompt);
      if (spawn) dispatched.add(prompt);
      const delta = spawn
        ? {
            tool_calls: [
              {
                index: 0,
                id: prompt,
                type: 'function',
                function: { name: 'sessions_spawn', arguments: JSON.stringify({ prompt }) },
              },
            ],
          }
        : { content: child ? 'SUBTASK_DONE' : 'PARENT_DONE' };
      const frame = (delta: object, finish_reason: string | null) =>
        'data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
      response.end(frame(delta, null) + frame({}, spawn ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
    });
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('Missing fixture port');
      const baseUrl = 'http://127.0.0.1:' + address.port;
      const client = await native.instances.ensureHost(native.instance.id);
      brain = new BotDshBrain({ getHost: async () => ({ client }) });
      const task = {
        laneId: 'stop-tree',
        cwd: path.join(native.root, 'local'),
        system: 'Native subagent stop test',
        role: 'worker' as const,
        workerAccess: 'full' as const,
        tools: [],
        workerTools: [],
        model: { apiFormat: 'openai_chat' as const, model: 'scripted', baseUrl, apiKey: 'local' },
        callback: { url: baseUrl + '/bot/tool', token: 'f'.repeat(64) },
      };
      const controller = new AbortController();
      const running = brain
        .run({ ...task, eventId: 'first', prompt: 'PARENT_FIRST', signal: controller.signal })
        .catch((error) => error);
      try {
        await vi.waitFor(() => expect(pending).toBe(true), { timeout: 20000 });
      } finally {
        controller.abort(new Error('User stopped this turn'));
      }
      const result = await running;
      expect(result).toBeInstanceOf(BotDshAbortAcknowledgedError);
      expect(result.result.status).toBe('cancelled');
      await vi.waitFor(() => expect(aborted).toBe(true), { timeout: 5000 });
      expect(await brain.run({ ...task, eventId: 'second', prompt: 'PARENT_SECOND' })).toMatchObject({
        status: 'succeeded',
      });
      expect(resumed).toBe(true);
      await brain.archive(task.laneId);
    } finally {
      try {
        await brain?.close();
      } finally {
        try {
          await native.close();
        } finally {
          server.closeAllConnections();
          server.close();
        }
      }
    }
  },
  120000,
);
