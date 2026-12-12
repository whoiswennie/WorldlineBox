import path from 'node:path';

// The rc.5 JSONL backend forwards *every* event of a live Session to any
// open writer for its id. Keep the durable writer and the evidence-bearing
// Agent in disjoint lifetimes. Both use the same native Session identity.
async function writeNotice(ctx, header, input, key, text, activity) {
  const persistence = ctx.get('sessionPersistence');
  if (ctx.sessions.get(header.id)) throw Error('Diary lane is busy.');
  let writer;
  try {
    try { writer = await persistence.open(header.id, 'write'); }
    catch (error) {
      if (error.name !== 'SessionPersistenceNotFoundError') throw error;
      writer = await persistence.create(header);
    }
    if (path.resolve(writer.header.cwd) !== path.resolve(header.cwd)) throw Error('Diary Session workspace changed.');
    const { events } = await writer.read();
    const prior = events.find(event => event.type === 'user/message');
    if (prior && (prior.data.source?.kind !== 'worldlinebox-diary-work'
      || prior.data.source.worldlineboxAudience?.conversationId !== input.audience?.conversationId))
      throw Error('Diary Session ownership changed.');
    const id = 'worldlinebox-diary-work:' + key;
    if (events.some(event => event.type === 'user/message' && event.data.id === id)) return events;
    const time = Date.now(), additions = [];
    if (!events.some(event => event.type === 'session/title')) additions.push({
      seq: events.length, time, type: 'session/title', data: { title: input.sessionTitle, messageSeqs: [], source: { kind: 'user' } },
    });
    // DSH uses an actual turn/start to distinguish a chat from a blank Session.
    // The synopsis has its own contiguous sequence; do not copy native payloads.
    const turn = (events.findLast(event => event.type === 'turn/start')?.data.turn ?? 0) + 1;
    if (activity?.startedAt) additions.push({ seq: events.length + additions.length, time: activity.startedAt, type: 'turn/start', data: { turn } });
    additions.push({ seq: events.length + additions.length, time: activity?.endedAt ?? time, type: 'user/message', surfaceOp: 'append',
      data: { id, role: 'user', source: { kind: 'worldlinebox-diary-work', form: 'notice', summary: text.slice(0, 120),
        ...(input.audience && { worldlineboxAudience: input.audience }) }, content: [{ type: 'text', text }] } });
    if (activity?.startedAt) additions.push({ seq: events.length + additions.length, time: activity.endedAt ?? time, type: 'turn/end',
      data: { turn, reason: { kind: key === 'succeeded' ? 'completed' : 'interrupted' } } });
    await writer.append(additions);
    await writer.flush();
    return events.concat(additions);
  } finally { await writer?.close(); }
}

export function diaryActivity(events, tools) {
  const counts = new Map();
  for (const { type, data } of events) if (type === 'tool/call' && tools.some(tool => tool.name === data.name))
    counts.set(data.name, (counts.get(data.name) ?? 0) + 1);
  return { startedAt: events.find(event => event.type === 'turn/start')?.time,
    endedAt: events.findLast(event => event.type === 'turn/end')?.time, tools: [...counts] };
}

// 0.3 folds the State Map on the data's owning service. A restore may append
// session/end-seed, so flush that marker before recording its checkpoint. Only
// open the sanitized log after both the live Agent and notice writer released it.
export async function checkpointDiarySynopsis(ctx, id, events, prepareLegacy) {
  const cache = ctx.get('sessionProjectionCache');
  if (!cache) return;
  const projections = ctx.get('sessionProjections');
  if (typeof projections.getProjections === 'function') {
    const data = await ctx.get('sessionData').open(id, { mode: 'write', signal: AbortSignal.timeout(30000) });
    try {
      const synopsis = ctx.sessions.prepare(data, { mode: 'restore' });
      await data.flush();
      await cache.write(synopsis);
    } finally { await data.close(); }
  } else {
    const synopsis = prepareLegacy(events);
    projections.hydrate(synopsis, {}, events, 0);
    await cache.write(synopsis);
  }
}

export async function createDiarySession(ctx, input, meta, setup, readReceipt) {
  const { sessionId: id, selection: agentOptions } = input;
  if (input.sessionTitle && input.workspaceTitle) {
    const stored = await ctx.get('sessionPersistence').stat(id);
    if (stored) meta = { ...meta, createdAt: stored.header.createdAt };
  }
  let header, start, prepareSynopsis;
  if (typeof ctx.agents.createFromData === 'function') {
    const [{ ArraySessionData }, { buildSessionHeader, checkSessionLog }] = await Promise.all([
      import('@deepseek-ai/dsh-session-data'), import('@deepseek-ai/dsh-session'),
    ]);
    header = buildSessionHeader(id, meta);
    const service = ctx.get('sessionData');
    const sessionData = events => new ArraySessionData(checkSessionLog(id, header, events, undefined, 'snapshot'), service);
    start = () => ctx.agents.createFromData(sessionData([]), { mode: 'create', agentOptions, setup });
    prepareSynopsis = events => ctx.sessions.prepare(sessionData(events), { mode: 'restore' });
  } else {
    const loop = ctx.get('agentLoop');
    if (!loop?.initializeAgent || !ctx.sessions.prepare) throw Error('此 DSH 版本不支持陪伴整理会话。');
    const session = ctx.sessions.prepare(id, { meta });
    header = session.header;
    start = () => loop.initializeAgent(ctx, { session, agentOptions, source: 'startup', setup });
    prepareSynopsis = events => ctx.sessions.prepare(id, { meta: header, seed: events });
  }
  if (!input.sessionTitle || !input.workspaceTitle) return start(); // Older hosts did not request a workbench record.
  await writeNotice(ctx, header, input, 'created', '陪伴整理任务已建立。' + input.sessionTitle);
  const handle = await start();
  let released = false, finished = false, closing, localActivity;
  return { agent: handle.agent, dispose() {
    return closing ??= (async () => {
      if (finished) return;
      localActivity ??= diaryActivity(handle.agent.session.snapshotEvents(), input.tools);
      if (!released) { await handle.dispose(); released = true; }
      const receipt = await readReceipt();
      const status = receipt?.result?.status, activity = receipt?.diaryActivity ?? localActivity;
      const label = { succeeded: '本轮撰写已完成。定稿与入库状态见记忆工作台。', failed: '本轮撰写失败。', cancelled: '本轮撰写已取消。' }[status];
      if (label || activity.startedAt) {
        const summary = activity.tools.map(([name, count]) => name + ' × ' + count).join('、');
        const events = await writeNotice(ctx, header, input, label ? status : 'interrupted', (label ?? '本次整理中断。') + (summary ? ' 本轮工具调用：' + summary : ''), activity);
        // The sidebar reads a separate durable projection cache. A replayed
        // receipt releases an empty Agent, so rebuild that cache from the
        // exact persisted synopsis even when this notice already exists.
        await checkpointDiarySynopsis(ctx, id, events, prepareSynopsis);
      }
      finished = true;
    })().finally(() => { closing = undefined; });
  }, get released() { return released; } };
}
