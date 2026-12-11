import { expect, it } from 'vitest';
import { BotToolServer } from '../../src/main/companion-bot/tool-server';
import {z} from 'zod';
import { BotBackpressureError, BotActivityLimitError } from '../../src/main/companion-bot/activity-budget';

it('binds diary record and memory reads to the token for their active diary event', async () => {
  const server = new BotToolServer(async () => 'read');
  const laneId = 'presence-diary-fixture';
  const send = (auth: { url: string; token: string }, eventId: string) => fetch(auth.url, {
    method: 'POST', headers: { authorization: 'Bearer ' + auth.token },
    body: JSON.stringify({ laneId, eventId, callId: 'read', name: 'presence_records', args: {} }),
  });
  try {
    const router = await server.start(), diary = await server.forWorker(laneId, 'entry');
    expect((await send(router, 'entry')).status).toBe(403);
    expect((await send(diary, 'other-entry')).status).toBe(403);
    expect((await send(diary, 'entry')).status).toBe(200);
    server.releaseWorker(laneId);
    expect((await send(diary, 'entry')).status).toBe(401);
  } finally { await server.close(); }
});

it('drains aborted asynchronous callbacks before shutdown returns and rejects new capabilities', async () => {
  let entered!: () => void, release!: () => void, drained = false, closed = false;
  const ready = new Promise<void>(resolve => { entered = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
  const server = new BotToolServer(async (_call, signal) => { entered(); await gate; expect(signal.aborted).toBe(true); drained = true; return {}; });
  const capability = await server.start();
  const request = fetch(capability.url, { method: 'POST', headers: { authorization: `Bearer ${capability.token}` },
    body: JSON.stringify({ laneId: 'router', eventId: 'event', callId: 'files', name: 'chat_list_files', args: {} }) }).catch(() => undefined);
  await ready;
  const shutdown = server.close().then(() => { closed = true; });
  try {
    await Promise.resolve(); expect(closed).toBe(false);
    await expect(server.start()).rejects.toThrow('正在关闭');
    release(); await shutdown; await request; expect(drained).toBe(true); expect(closed).toBe(true);
  } finally { release(); await shutdown; }
});

it('revokes in-flight callbacks before a paused task obtains a fresh callback capability', async () => {
  let release!: () => void, entered!: () => void, oldSignal: AbortSignal | undefined, publications = 0;
  const gate = new Promise<void>(resolve => { release = resolve; }), admitted = new Promise<void>(resolve => { entered = resolve; });
  const server = new BotToolServer(async (_call, signal) => {
    if (!oldSignal) { oldSignal = signal; entered(); await gate; }
    signal.throwIfAborted(); publications++; return { sent: true };
  });
  const send = (capability: { url: string; token: string }) => fetch(capability.url, { method: 'POST', headers: { authorization: `Bearer ${capability.token}` },
    body: JSON.stringify({ laneId: 'worker-task', eventId: 'work-task', callId: 'publish', name: 'worker_chat_send_file', args: { path: 'output.txt' } }) });
  try {
    const original = await server.forWorker('worker-task', 'work-task'), old = send(original);
    await admitted; server.releaseWorker('worker-task');
    expect(oldSignal?.aborted).toBe(true);
    const resumed = await server.forWorker('worker-task', 'work-task');
    expect((await send(original)).status).toBe(401);
    expect((await send(resumed)).status).toBe(200);
    release(); expect((await old).status).toBe(400);
    expect(publications).toBe(1);
  } finally { release(); await server.close(); }
});
it('keeps native callback identity out of strict tool arguments for both current and older bridge payloads',async()=>{
  const seen:unknown[]=[];
  const server=new BotToolServer(async call=>{seen.push(call);return z.strictObject({query:z.string()}).parse(call.args);});
  const capability=await server.forWorker('turn-e','e');
  const send=(extra:object,args:object)=>fetch(capability.url,{method:'POST',headers:{authorization:'Bearer '+capability.token},body:JSON.stringify({laneId:'turn-e',eventId:'e',callId:'call',name:'memory_search',args,...extra})});
  try{
    const current=await send({nativeSessionId:'native',nativeCallId:'raw-call'},{query:'资料'});expect(current.status).toBe(200);
    const legacy=await send({},{query:'资料',nativeSessionId:'native',nativeCallId:'raw-call'});expect(legacy.status).toBe(200);
    expect(seen[0]).toEqual(seen[1]);expect(seen[0]).toMatchObject({args:{query:'资料'},nativeSessionId:'native',nativeCallId:'raw-call'});
    expect((await send({nativeSessionId:'another'},{query:'资料',nativeSessionId:'native'})).status).toBe(400);
    expect((await send({},{query:'资料',unexpected:'still rejected'})).status).toBe(400);
  }finally{await server.close();}
});

it('distinguishes a retryable full queue from a limit on autonomous activity', async()=>{
  const server=new BotToolServer(async call=>{
    if(call.name==='companion_group') throw new BotBackpressureError('收件队列已满');
    throw new BotActivityLimitError('自主活动额度已用完');
  });
  try{
    const auth=await server.forWorker('lane','event');
    for(const [name,status,code,retryable] of [
      ['companion_group',429,'BOT_BACKPRESSURE',true],['world',409,'BOT_ACTIVITY_LIMIT',false]
    ] as const){
      const response=await fetch(auth.url,{method:'POST',headers:{authorization:'Bearer '+auth.token},body:JSON.stringify({laneId:'lane',eventId:'event',callId:name,name,args:{}})});
      expect(response.status).toBe(status); expect(await response.json()).toMatchObject({ok:false,code,retryable});
    }
  }finally{await server.close();}
});
