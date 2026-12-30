import { expect, it } from 'vitest';
import { nativeServiceFixture, waitNative } from '../fixtures/bot-native-service';

it('runs independent self steps and publishes the result into the owning topic', async () => {
  const fixture = await nativeServiceFixture(async input => {
    const payload = JSON.parse(input.prompt.slice(input.prompt.indexOf('{'))) as { task?: string };
    return `完成 ${payload.task ?? '任务'}`;
  });
  try {
    const { service } = fixture;
    const person = service.store.createCompanion({ id:'work-owner', name:'工作伙伴', persona:'负责核对工作' });
    const conversationId = service.store.openDirect(person.id).id;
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
    expect(snapshot.messages.some(message => message.topic?.id === result.work!.topicId && message.content.includes('完成'))).toBe(true);
  } finally { await fixture.close(); }
});

it('rejects cyclic work plans before creating a side effect', async () => {
  const fixture = await nativeServiceFixture(async () => 'unused');
  try {
    const person = fixture.service.store.createCompanion({ id:'cycle-owner', name:'循环检查', persona:'负责检查' });
    const conversationId = fixture.service.store.openDirect(person.id).id;
    await expect(fixture.service.handle({ type:'work.start', conversationId, requestId:'cycle-work', workspace:'separate', allowWrite:false,
      plan:{ goal:'不应创建', acceptance:'', steps:[
        { executor:'self', instruction:'A', after:[1] },
        { executor:'self', instruction:'B', after:[0] },
      ] } })).rejects.toThrow('循环');
    expect(fixture.service.store.taskTransaction(sql => sql.prepare('SELECT COUNT(*) AS count FROM bot_topic_work').get() as { count:number }).count).toBe(0);
  } finally { await fixture.close(); }
});
