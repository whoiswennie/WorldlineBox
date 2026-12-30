import { expect, it } from 'vitest';
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { nativeServiceFixture } from '../fixtures/bot-native-service';

// Explicit opt-in: two short billable prompts, no user files or model credentials in this fixture.
it.runIf(process.env.WLB_WORK_LIVE === '1')('delivers independent Codex and ACP jobs in one private conversation', async () => {
  const {service,root,close}=await nativeServiceFixture(async()=>{throw Error('unexpected local model');});
  try {
    const adapter=process.env.WLB_WORK_ACP_ENTRY!, node=process.env.WLB_WORK_NODE!;
    expect(path.isAbsolute(adapter) && path.isAbsolute(node)).toBe(true);
    await writeFile(path.join(root,'executors.json'),JSON.stringify([{id:'review',label:'Codex ACP',program:node,args:[adapter]}]));
    const owner=service.store.createCompanion({name:'负责人',persona:'统筹',id:'coord'});
    const conversationId=service.store.openDirect(owner.id).id;
    const request=await service.handle({type:'work.options',conversationId});
    expect(request.workOptions?.executors.map(p=>p.id)).toEqual(['cli:codex','cli:review']);
    const jobs=[];
    for (const [executor,goal] of [
      ['cli:codex','图片素材验收，共 53 张，已确认 18 张，已单独移出重复 7 张。剩下几张待确认？仅回答“待确认 N 张”，无需调用工具。'],
      ['cli:review','检查导出回归记录。24 个通过，3 个跳过，2 个失败。剔除跳过后运行了多少个？仅回答“已运行 N 个”，无需调用工具。'],
    ] as const) {
      const result=await service.handle({type:'work.start',requestId:executor,conversationId,workspace:'separate',allowWrite:false,
        plan:{goal,acceptance:'',steps:[{executor,instruction:goal,after:[]}]}});
      jobs.push(result.work!);
    }
    const read=async()=> (await service.handle({type:'state',conversationId,surface:'chat'})).snapshot!;
    let state=await read();
    expect(state.activeWork).toHaveLength(2);
    const end=Date.now()+390000;
    let previous='';
    while (state.activeWork!.length && Date.now()<end) {
      const facts=state.activeWork!.map(w=>w.steps[0]!.label+' '+w.state+' '+w.steps[0]!.attempts.at(-1)?.detail).join(' / ');
      if (facts!==previous) { console.log(facts.slice(0,270)); previous=facts; }
      if (state.activeWork!.every(w=>['unknown','failed'].includes(w.state))) break;
      await new Promise(r=>setTimeout(r,600));state=await read();
    }
    for (const [i,job] of jobs.entries()) {
      const card=state.messages.find(m=>m.id===job.messageId)!.work!;
      expect(card.state,card.steps[0]!.attempts.at(-1)?.detail).toBe('done');
      const delivery=state.messages.find(m=>m.id===card.deliveryId)!;
      expect(delivery.topic?.id).toBe(job.topicId);
      expect(delivery.content).toContain(i===0?'28':'26');
      console.log(card.steps[0]!.label,delivery.content.slice(0,50));
    }
  } finally { await close(); }
},430000);

it.runIf(process.env.WLB_WORK_LIVE === '1')('hands off the same project from Codex to ACP after a verified read',async()=>{
  const {service,root,close}=await nativeServiceFixture(async()=>{throw Error('unexpected local model');});
  try {
    await writeFile(path.join(root,'executors.json'),JSON.stringify([{id:'review',label:'Codex ACP',
      program:process.env.WLB_WORK_NODE,args:[process.env.WLB_WORK_ACP_ENTRY]}]));
    const actor=service.store.createCompanion({name:'项目负责人',persona:'项目核验',id:'handover'});
    const conversationId=service.store.openDirect(actor.id).id;
    const project=path.join(root,'fixture');
    await mkdir(project);
    service.store.setMetadata('workspace-exact:'+actor.id,project);
    await writeFile(path.join(project,'batch.json'),JSON.stringify({batch:'batch-2026-12-30',images:[{size:79},{size:362},{size:845}]}));
    const state=async()=> (await service.handle({type:'state',conversationId,surface:'chat'})).snapshot!;
    const wait=async()=>{
      const until=Date.now()+365000;
      for (;;) {
        const current=(await state()).activeWork?.[0];
        if (!current || Date.now()>until) throw Error('No review');
        if (!['running','queued'].includes(current.state)) return current;
        await new Promise(r=>setTimeout(r,600));
      }
    };
    await service.handle({type:'work.start',conversationId,requestId:'export',workspace:'project',allowWrite:false,
      plan:{goal:'验收图片清单。只使用当前目录的样例，不联网，不访问其他目录。',acceptance:'批次号一致，size 求和正确。',
        steps:[{executor:'cli:codex',instruction:'只读读取 batch.json，返回其中 batch 和所有 size 的总和。不要创建或修改文件，直接返回“批次 batch-2026-12-30，总数 1286”。',after:[]}] }});
    const first=await wait();
    expect(first.state,first.steps[0]?.attempts.at(-1)?.detail).toBe('review');
    const filename=path.join(project,'batch.json');
    const before=await readFile(filename,'utf8');
    expect(JSON.parse(before.replace(/^\uFEFF/u,''))).toEqual({batch:'batch-2026-12-30',images:[{size:79},{size:362},{size:845}]});
    expect(JSON.stringify(first)).toContain('1286');
    await service.handle({type:'work.action',conversationId,workId:first.id,revision:first.revision,action:'handoff',step:0,executor:'cli:review',
      note:'只读核对 batch.json，直接返回其中的批次号和总数。不要修改文件。'});
    const verify=await wait();
    const step=verify.steps[0]!;
    expect(verify.state,step.attempts.at(-1)?.detail).toBe('review');
    expect(step.attempts.map(a=>a.label)).toEqual(['Codex','Codex ACP']);
    expect(step.attempts[1]!.output).toContain('batch-2026-12-30');
    expect(step.attempts[1]!.output).toContain('1286');
    expect(await readFile(filename,'utf8')).toBe(before);
    await service.handle({type:'work.action',conversationId,workId:verify.id,revision:verify.revision,action:'accept',step:0});
    const final=await state();
    expect(final.activeWork).toHaveLength(0);
    expect(final.messages.at(-1)?.topic?.id).toBe(first.topicId);
    expect(final.messages.at(-1)?.content).toContain('batch-2026-12-30');
  } finally { await close(); }
},780000);
