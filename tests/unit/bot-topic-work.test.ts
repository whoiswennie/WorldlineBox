import { expect, it } from 'vitest';
import { BotDshBrain } from '../../src/main/companion-bot/dsh-brain';
import { nativeCallback, nativeServiceFixture, waitNative } from '../fixtures/bot-native-service';

it('runs independent self steps and publishes the result into the owning topic', async () => {
  const fixture = await nativeServiceFixture(async input => {
    const payload = JSON.parse(input.prompt.slice(input.prompt.indexOf('{'))) as { task?: string };
    return `完成 ${payload.task ?? '任务'}`;
  });
  try {
    const { service } = fixture;
    const person = service.store.createCompanion({ id:'work-owner', name:'工作伙伴', persona:'负责核对工作' });
    const conversationId = service.store.openDirect(person.id).id;
    await service.handle({type:'app.connect',conversationId,appId:'box'});
    const result = await service.handle({ type:'work.start', conversationId, requestId:'parallel-work', workspace:'separate', allowWrite:false,
      plan:{ goal:'完成两项互不依赖的核对', acceptance:'', steps:[
        { executor:'self', instruction:'核对 A', after:[] },
        { executor:'self', instruction:'核对 B', after:[] },
      ] } });
    expect(result.work?.id).toBeTruthy();
    expect(service.store.taskTransaction(sql => sql.prepare('SELECT COUNT(*) AS count FROM bot_topic_work').get() as { count:number }).count).toBe(1);
    expect(result.ok).toBe(true);
    await waitNative(() => {
      const work = service.store.taskTransaction(sql => sql.prepare('SELECT data FROM bot_topic_work WHERE id=?').get(result.work!.id)) as { data:string } | undefined;
      return !!work && JSON.parse(work.data).work.state === 'done';
    });
    const snapshot = (await service.handle({ type:'state', conversationId, surface:'chat' })).snapshot!;
    const card = snapshot.messages.find(message => message.id === result.work!.messageId)?.work;
    expect(card?.state).toBe('done');
    expect(card?.steps.map(step => step.state)).toEqual(['done','done']);
    const delivery = snapshot.messages.findLast(message => message.topic?.id === result.work!.topicId && message.content.includes('完成'));
    expect(delivery).toBeTruthy();
    expect(snapshot.messages.at(-1)?.id).toBe(delivery?.id);
    expect(snapshot.workDirectory?.some(work => work.id === result.work!.id)).toBe(true);
    expect(snapshot.workTotal).toBe(1);
    expect(await service.handle({type:'work.directory',conversationId,offset:1})).toMatchObject({ok:true,workDirectory:[]});
  } finally { await fixture.close(); }
});

it('looks up just the requested notebook reply across topics and rejects a different conversation', async () => {
  const fixture=await nativeServiceFixture(async ()=>'已经检查');
  const {service}=fixture;
  try {
    const open=async (id:string)=>{
      const person=service.store.createCompanion({id,name:id,persona:'检查工作'});
      const conversationId=service.store.openDirect(person.id).id;
      await service.handle({type:'app.connect',conversationId,appId:'box'});
      return conversationId;
    };
    const conversationId=await open('work-note-owner');
    const sent=await service.handle({type:'message.send',conversationId,requestId:'note-turn',content:'检查网页'});
    const replyId=sent.replyMessageIds![0]!;
    await waitNative(()=>service.store.getMessage(replyId)?.status==='sent');
    const original=service.store.getMessage(replyId)!;
    await service.handle({type:'topic.new',conversationId,requestId:'other-topic'});
    const result=await service.handle({type:'work.turn',conversationId,replyId});
    expect(result.workTurn).toMatchObject({id:replyId,conversationId,sequence:original.sequence,execution:{status:'succeeded'}});
    expect(result.workTurn).not.toHaveProperty('content');
    expect(result.snapshot).toBeUndefined();
    const other=await open('other-work-note-owner');
    expect((await service.handle({type:'work.turn',conversationId:other,replyId})).workTurn).toBeUndefined();
  } finally { await fixture.close(); }
});

it('rejects cyclic work plans before creating a side effect', async () => {
  const fixture = await nativeServiceFixture(async () => 'unused');
  try {
    const person = fixture.service.store.createCompanion({ id:'cycle-owner', name:'循环检查', persona:'负责检查' });
    const conversationId = fixture.service.store.openDirect(person.id).id;
      await fixture.service.handle({type:'app.connect',conversationId,appId:'box'});
    await expect(fixture.service.handle({ type:'work.start', conversationId, requestId:'cycle-work', workspace:'separate', allowWrite:false,
      plan:{ goal:'不应创建', acceptance:'', steps:[
        { executor:'self', instruction:'A', after:[1] },
        { executor:'self', instruction:'B', after:[0] },
      ] } })).rejects.toThrow('循环');
    expect(fixture.service.store.taskTransaction(sql => sql.prepare('SELECT COUNT(*) AS count FROM bot_topic_work').get() as { count:number }).count).toBe(0);
  } finally { await fixture.close(); }
});

it('lets the current companion dispatch a read-only work plan from normal dialogue', async () => {
  let receipt: { ok: boolean; result?: { status?: string; workId?: string } } | undefined;
  const fixture = await nativeServiceFixture(async input => {
    receipt = await nativeCallback(input, 'companion_work', {
      nativeSessionId:BotDshBrain.sessionId(input.laneId), operation:'dispatch',
      plan:{goal:'读取项目状态',acceptance:'',steps:[{executor:'self',instruction:'只读核对当前项目状态',after:[]}]},
    }, 'dialogue-dispatch');
    return '已交给工作队列';
  });
  try {
    const person = fixture.service.store.createCompanion({ id:'dialogue-work-owner', name:'对话负责人', persona:'负责安排工作' });
    const conversationId = fixture.service.store.openDirect(person.id).id;
    await fixture.service.handle({type:'app.connect',conversationId,appId:'box'});
    await fixture.service.handle({type:'message.send',conversationId,content:'请你安排一个后台核对',requestId:'dialogue-dispatch-turn'});
    await waitNative(() => !!receipt);
    expect(receipt?.ok).toBe(true);
    expect(receipt?.result?.status).toBe('queued');
    expect(receipt?.result?.workId).toBeTruthy();
  } finally { await fixture.close(); }
});
