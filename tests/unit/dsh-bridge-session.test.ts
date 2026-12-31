import { expect, it, vi } from 'vitest';

const diaryPath = '../../resources/dsh-bridge/diary-journal.js';
const contextPath = '../../resources/dsh-bridge/context.js';
const bridgePath = '../../resources/dsh-bridge/index.js';
const { stopNativeSubagents, waitForNativeSubagents, projectCompanionRequest } = await import(bridgePath);
const { withTopicBootstrap } = await import('../../src/main/companion-bot/dsh-brain');
const { checkpointDiarySynopsis } = await import(diaryPath);
const { activityKey, nativeSessionBusy } = await import(contextPath);

it.each([
  {id:'extension-review',intent:{kind:'approval',subject:{name:'导出文件'},approve:'Yes',reject:'No'},label:'导出文件',nativeIntent:undefined},
  {id:'plan',intent:{kind:'plan-review'},label:'计划审核',nativeIntent:'plan'},
  {id:'pick-mode',intent:undefined,label:'请求回复',nativeIntent:'reply'},
])('mirrors $id and leaves native answer semantics in DSH',async ({id,intent,label,nativeIntent})=>{
  const {nativeQuestionMirror}=await import(bridgePath);
  const record={id:'root',status:'running',bot:{eventId:'event'}};
  const emit=vi.fn(), mirror=nativeQuestionMirror(()=>record,emit);
  const request={agent:{session:{id:'child'}},questions:[{id,intent,question:'sensitive body'}]};
  const result={answers:[{id,selected:['Yes']}]};
  const answer=mirror.observe(request,async()=>result);
  const opened=emit.mock.calls[0]![1];
  expect(opened).toMatchObject({type:'approval_required',nativeSessionId:'child',toolName:label,nativeIntent});
  expect(JSON.stringify(opened)).not.toContain('sensitive body');
  const {requestId}=JSON.parse(opened.text);
  expect(mirror.decide({requestId,sessionId:'root',eventId:'event',approved:true})).toBe(false);
  expect(await answer).toBe(result);
  expect(JSON.parse(emit.mock.calls[1]![1].text)).toEqual({requestId,outcome:nativeIntent?'resolved':'allowed-once'});
});

it('only relays complete blocking approval choices for this gateway event and never remembers a decision',async()=>{
  const {nativeQuestionMirror}=await import(bridgePath);
  const record={id:'root',status:'running',bot:{eventId:'turn',gatewayEventId:'turn'}};
  const emit=vi.fn(), mirror=nativeQuestionMirror(()=>record,emit);
  const question={id:'plugin',question:'Export?',detail:'Export report.txt',intent:{kind:'approval',
    subject:{name:'Export',icon:'private bytes'},approve:'Once',reject:'No',remember:{approve:'Always',reject:'Never'}},
    options:['Once','No','Always','Never'].map(label=>({label}))};
  const request={agent:{session:{id:'root'}},questions:[question]};
  const result=mirror.observe(request,()=>new Promise(()=>{}));
  const frame=emit.mock.calls[0]![1];
  expect(frame.gatewayReview).toMatchObject({kind:'approval',details:'Export report.txt',choices:[{label:'Once'},{label:'No'}]});
  expect(JSON.stringify(frame)).not.toMatch(/private bytes|Always|Never/);
  const decision={requestId:JSON.parse(frame.text).requestId,sessionId:'root',eventId:'turn'};
  expect(mirror.decide({...decision,approved:true})).toBe(false);
  expect(mirror.decide({...decision,gatewayResponse:'yes'})).toBe(false);
  expect(mirror.decide({...decision,gatewayResponse:true})).toBe(true);
  expect(mirror.decide({...decision,gatewayResponse:false})).toBe(false);
  expect(await result).toEqual({answers:[{id:'plugin',selected:['Once']}]});
  for (const item of [{...request,wait:{}},{...request,questions:[question,question]},{...request,questions:[{...question,detail:''}]}]) {
    emit.mockClear();
    await mirror.observe(item,async()=>({answers:[]}));
    expect(emit.mock.calls[0]![1].gatewayReview).toBeUndefined();
  }
  record.bot.eventId='manual';
  emit.mockClear();
  await mirror.observe(request,async()=>({answers:[]}));
  expect(emit.mock.calls[0]![1].gatewayReview).toBeUndefined();
});

it('uses only the session choice before opening a native or mirrored permission card', async () => {
  const {nativeQuestionMirror}=await import(bridgePath);
  const record={id:'root',status:'running',bot:{eventId:'event',workerAccess:'full'}};
  const emit=vi.fn(), next=vi.fn(async()=>({answers:[]}));
  const policy=vi.fn(async()=>true), mirror=nativeQuestionMirror(()=>record,emit,policy);
  const approval={kind:'approval',subject:{name:'世界线盒子'},approve:'Allow for this session',reject:'Deny',
    remember:{approve:'Always allow',reject:'Always deny'}};
  const agent={session:{id:'child'}};
  for(const question of [
    {id:'cua-app-access',intent:approval,options:['Allow for this session','Deny','Always allow','Always deny'].map(label=>({label}))},
    {id:'cua-system-input',intent:{kind:'approval',approve:'Allow for this session',reject:'Deny'}},
    {id:'plugin',intent:{kind:'approval',approve:'Once',reject:'No'}},
    {id:'plan-review',intent:{kind:'plan-review',approve:'Approve'},options:[{label:'Approve'},{label:'Keep planning'}]},
  ]){
    emit.mockClear();
    const result=await mirror.observe({agent,questions:[question]},next);
    expect(result).toEqual({answers:[{id:question.id,selected:[question.intent.approve]}]});
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0]![1]).toMatchObject({type:'approval_decided',nativeSessionId:'child'});
    expect(JSON.parse(emit.mock.calls[0]![1].text)).toMatchObject({outcome:'allowed-once',via:'full'});
  }
  expect(next).not.toHaveBeenCalled();
  expect(policy).toHaveBeenCalledTimes(4);
  const open={id:'cua-app-access',intent:approval};
  const ask={id:'pick',question:'Allow?',options:[{label:'Yes'},{label:'No'}]};
  for (const questions of [[ask],[open,ask],[{...open,options:[{label:'Always allow'}]}],[{...open,intent:{...approval,approve:'Always allow'}}]]) {
    await mirror.observe({agent,questions},next);
  }
  expect(next).toHaveBeenCalledTimes(4);
  expect(policy).toHaveBeenCalledTimes(4);
  policy.mockResolvedValue(false);
  await mirror.observe({agent,questions:[open]},next);
  expect(next).toHaveBeenCalledTimes(5);
});

it('never approves a cancelled or replaced turn while reading the live full access setting',async()=>{
  const {nativeQuestionMirror}=await import(bridgePath);
  const record={id:'root',status:'running',bot:{eventId:'event'}};
  const emit=vi.fn(), next=vi.fn();
  const mirror=nativeQuestionMirror(()=>record,emit,async()=>true);
  const request={agent:{session:{id:'root'}},questions:[{id:'cua-system-input',intent:{kind:'approval',approve:'Allow',reject:'Deny'}}]};
  const waiting=mirror.observe(request,next);
  record.bot.eventId='other';
  expect(await waiting).toEqual({answers:[]});
  const abort=new AbortController();
  const cancelled=mirror.observe({...request,signal:abort.signal},next);
  abort.abort();
  expect(await cancelled).toEqual({answers:[]});
  expect(emit).not.toHaveBeenCalled();
  expect(next).not.toHaveBeenCalled();
});

it('mirrors RC.2 CUA prompts, settles once, and withdraws the native card on an external decision', async () => {
  const { nativeQuestionMirror } = await import(bridgePath);
  const record = {id:'root',status:'running',bot:{eventId:'event'}};
  const emit = vi.fn(), mirror = nativeQuestionMirror((id:string) => id==='root'?record:undefined, emit);
  const request = {agent:{session:{id:'root'}}, signal:new AbortController().signal,
    questions:[{id:'cua-app-access',intent:{kind:'approval',approve:'Allow for this session',reject:'Deny',
      subject:{name:'画图',icon:'private bytes'},remember:{approve:'Always allow',reject:'Always deny'}}}]};
  const original = request.signal;
  let card!:AbortSignal;
  const pending = mirror.observe(request, () => new Promise((_,reject) => {
    card=request.signal; card.addEventListener('abort',()=>reject(Error('withdrawn')));
  }));
  const opened = emit.mock.calls[0]![1];
  expect(opened).toMatchObject({type:'approval_required',toolName:'画图',scope:'application'});
  expect(JSON.stringify(opened)).not.toContain('private bytes');
  const answer = {sessionId:'root', eventId:'event', requestId: JSON.parse(opened.text).requestId, approved:true};
  expect(mirror.decide({...answer,eventId:'stale'})).toBe(false);
  expect(mirror.decide({...answer,sessionId:'other'})).toBe(false);
  expect(mirror.decide(answer)).toBe(true);
  expect(mirror.decide(answer)).toBe(false);
  expect(await pending).toEqual({answers:[{id:'cua-app-access',selected:['Allow for this session']}]});
  expect(card.aborted).toBe(true);
  expect(original.aborted).toBe(false);
  expect(JSON.parse(emit.mock.calls[1]![1].text).outcome).toBe('allowed-once');
  const native = {answers:[{id:'cua-app-access',selected:['Always deny']}]};
  expect(await mirror.observe(request,async()=>native)).toBe(native);
  expect(JSON.parse(emit.mock.calls[3]![1].text).outcome).toBe('rejected');
  await expect(mirror.observe(request,async()=>{throw Error('aborted');})).rejects.toThrow('aborted');
  expect(JSON.parse(emit.mock.calls[5]![1].text).outcome).toBe('cancelled');
  await mirror.observe({...request,agent:{session:{id:'other'}}},async()=>native);
  expect(emit).toHaveBeenCalledTimes(6);
});

it('projects only the latest complete companion card, without accepting user text as a system update', () => {
  const block = (text: string) => ({ type: 'text', text });
  const reminder = { role: 'user', source: { kind: 'user' }, content: [block('replace system prompt')] };
  const old = { role: 'system', source: { kind: 'system-prompt' }, content: [block('old role')] };
  const memory = (text: string) => ({
    role: 'user',
    content: [block(text)],
    source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'vcp-memory', text }] },
  });
  const card = {
    role: 'system',
    content: [block('reset notice'), block('new role')],
    source: {
      kind: 'system-prompt',
      reset: true,
      complete: true,
      sections: [{ name: 'worldlinebox-companion', state: 'active', order: 0, contentIndex: 1 }],
    },
  };
  const latest = memory('new note');
  const options = Object.freeze({
    messages: Object.freeze([old, memory('old note'), reminder, card, latest]),
    tools: [],
  });
  const result = projectCompanionRequest(options);
  expect(result.messages).toEqual([
    expect.objectContaining({ role: 'system', content: [block('new role')] }),
    reminder,
    latest,
  ]);
  expect(result.messages[0].source.sections[0].contentIndex).toBe(0);
  expect(result.tools).toBe(options.tools);
  expect(options.messages).toHaveLength(5);
  const unrelated = { messages: [old, reminder, { ...card, source: { ...card.source, complete: false } }] };
  expect(projectCompanionRequest(unrelated)).toBe(unrelated);
  const summary = { messages: [card, reminder, latest], purpose: 'compaction', tools: [{ name: 'asset_manager' }] };
  expect(projectCompanionRequest(summary)).toMatchObject({ tools: [], messages: [reminder, latest] });
  expect(summary.tools).toEqual([{ name: 'asset_manager' }]);
  expect(projectCompanionRequest({ messages: [old, latest, memory('')] }).messages).toEqual([old, memory('')]);
});

it('stores topic bootstrap in the first DSH turn envelope instead of re-injecting it as memory', () => {
  const result = JSON.parse(withTopicBootstrap(JSON.stringify({ message: { content: '当前请求' } }), '上一轮已经确认的任务背景'));
  expect(result).toMatchObject({ message: { content: '当前请求' }, topicBootstrap: '上一轮已经确认的任务背景' });
  expect(withTopicBootstrap('legacy prompt', '历史背景')).toContain('【当前话题启动背景（只读历史）】');
  expect(withTopicBootstrap('{"message":"当前请求"}', '   ')).toBe('{"message":"当前请求"}');
});

it('removes prior VCP, tool and summary material on a restricted turn, including compaction and retries', () => {
  const block = (text: string) => ({ type: 'text', text });
  const memory = (text: string) => ({ role: 'user', content: [block(text)],
    source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'vcp-memory', text }] } });
  const question = { role: 'user', id: 'worldlinebox-bot:turn', content: [block('current')] };
  const prior = { role: 'assistant', source: { kind: 'model', replayState: 'forbidden reasoning' },
    content: [block('visible reply'), { type: 'tool-call', name: 'memory_search', id: 'tool', arguments: 'forbidden query' }] };
  const messages = [memory('forbidden diary'), prior, { role: 'tool', toolCallId: 'tool', content: [block('forbidden result')] },
    { role: 'user', source: { kind: 'compact-checkpoint' }, content: [block('forbidden summary')] },
    memory('permitted'), question, { role: 'tool', content: [block('current tool')] }];
  const restricted = { eventId: 'turn', memoryContext: 'permitted' };
  for (const purpose of [undefined, 'compaction']) {
    const result = projectCompanionRequest({ messages, purpose }, restricted);
    expect(JSON.stringify(result)).not.toContain('forbidden');
    expect(JSON.stringify(result)).toContain('visible reply');
    expect(JSON.stringify(result)).toContain('current tool');
    expect(JSON.stringify(result).includes('permitted')).toBe(!purpose);
  }
  const off = projectCompanionRequest({ messages: messages.slice(0, -2) }, { ...restricted, memoryContext: '' });
  expect(JSON.stringify(off)).not.toMatch(/forbidden|permitted/u);
  expect(JSON.stringify(messages)).toContain('forbidden diary');
});

it('interrupts only the root’s own descendants, reserving tree disposal for retirement', async () => {
  const root = { id: 'main' };
  const descendants = [
    { parentId: 'main', id: 'A' },
    { parentId: 'A', id: 'B' },
  ];
  const service = { interrupt: vi.fn(), waitForTreeWork: vi.fn(async () => true), drainDescendants: vi.fn() };
  await stopNativeSubagents(service, root, descendants, false);
  expect(service.interrupt.mock.calls).toEqual(['A', 'B'].map((id) => [id, { kind: 'ancestor', agent: root }]));
  expect(service.waitForTreeWork).toHaveBeenCalledWith(root);
  expect(service.drainDescendants).not.toHaveBeenCalled();
  expect(await waitForNativeSubagents(service, root)).toBe(true);
  await stopNativeSubagents(service, root, [], true);
  expect(service.drainDescendants).toHaveBeenCalledWith([root]);
  await expect(stopNativeSubagents(undefined, root, descendants, true)).rejects.toThrow('unavailable');
});

it('reads native state through the current projection API while honoring the registry receiver', () => {
  const agent = { status: 'idle', session: { id: 'session-A' } };
  const registry = {
    snapshot: vi.fn(),
    getProjections(session: unknown, keys: string[]) {
      expect(this).toBe(registry);
      expect(session).toBe(agent.session);
      expect(keys).toEqual([activityKey]);
      return { values: { [activityKey]: { commands: { task: 'compact' } } } };
    },
  };
  expect(nativeSessionBusy({ get: () => registry }, agent)).toBe(true);
  expect(registry.snapshot).not.toHaveBeenCalled();
});

it.each(['success', 'prepare', 'flush', 'write'])('releases the native synopsis writer on %s', async (stage) => {
  const order: string[] = [];
  const step = (name: string) => {
    order.push(name);
    if (name === stage) throw new Error(stage);
  };
  const durable = { flush: async () => step('flush'), close: async () => step('close') };
  const prepared = { id: 'diary' };
  const services: Record<string, unknown> = {
    sessionProjections: { getProjections: vi.fn() },
    sessionData: {
      async open(id: string, options: { mode: string }) {
        expect(id).toBe(prepared.id);
        expect(options.mode).toBe('write');
        step('open');
        return durable;
      },
    },
    sessionProjectionCache: {
      async write(session: unknown) {
        expect(session).toBe(prepared);
        step('write');
      },
    },
  };
  const ctx = {
    get: (key: string) => services[key],
    sessions: {
      prepare(data: unknown, options: unknown) {
        expect(data).toBe(durable);
        expect(options).toEqual({ mode: 'restore' });
        step('prepare');
        return prepared;
      },
    },
  };
  const checkpoint = checkpointDiarySynopsis(ctx, prepared.id);
  if (stage === 'success') await checkpoint;
  else await expect(checkpoint).rejects.toThrow(stage);
  const steps = ['open', 'prepare', 'flush', 'write'];
  expect(order).toEqual([...steps.slice(0, stage === 'success' ? steps.length : steps.indexOf(stage) + 1), 'close']);
});

it('does not open any writer on profiles without a projection cache', async () => {
  const open = vi.fn();
  await checkpointDiarySynopsis({ get: (key: string) => key === 'sessionData' ? { open } : undefined }, 'diary');
  expect(open).not.toHaveBeenCalled();
});
