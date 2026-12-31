import { expect, it, vi } from 'vitest';
import { nativeCallback, nativeServiceFixture, waitNative } from '../fixtures/bot-native-service';
import { appResults, appStep } from '../../src/main/companion-bot/app-presentation';
import type { BotToolCall } from '../../src/main/companion-bot/tool-server';
import type { BotAppId } from '../../src/shared/companion-apps';
import { botRequestSchema } from '../../src/shared/companion-bot';

it('only previews the current browser tab on the intended companion’s running desktop',async()=>{
  const previewTab=vi.fn(async()=> 'data:image/jpeg;base64,AAA');
  const fixture=await nativeServiceFixture(async()=>'',{
    previewTab,
    browserTool:async()=>({value:{tabs:[{id:'page-1',title:'示例',url:'https://example.org/'}]}}),
  });
  try {
    const {service}=fixture;
    const companionId=service.store.createCompanion({id:'preview-owner',name:'测试',persona:'测试电脑'}).id;
    const conversationId=service.store.openDirect(companionId).id;
    const computer={type:'computer',conversationId,companionId} as const;
    const preview={type:'computer.preview',conversationId,companionId,tabId:'page-1'} as const;
    await service.handle({type:'app.connect',conversationId,appId:'browser'});
    expect((await service.handle(preview)).ok).toBe(false);
    await service.handle({...computer,command:{action:'open',app:'browser'}});
    await service.handle({...computer,command:{action:'tab',app:'browser',tabId:'page-1'}});
    expect(await service.handle(preview)).toMatchObject({ok:true,appFrame:'data:image/jpeg;base64,AAA'});
    expect((await service.handle({...preview,tabId:'page-2'})).ok).toBe(false);
    expect((await service.handle({...preview,companionId:'another'})).ok).toBe(false);
    await service.handle({...computer,command:{action:'shutdown'}});
    expect((await service.handle(preview)).ok).toBe(false);
    expect(previewTab).toHaveBeenCalledOnce();
  } finally { await fixture.close(); }
});

it('shows parallel calls during execution, hydrates music results and keeps receipts outside the reply', async () => {
  let resolve!: () => void;
  const pending = new Promise<void>(done => { resolve = done; });
  const frame = vi.fn(async () => 'data:image/jpeg;base64,AAA');
  const browser = vi.fn();
  const fixture = await nativeServiceFixture(async run => {
    const visit = () => nativeCallback(run, 'browser', { action: 'open', url: 'https://example.org/path?secret=private' }, 'page');
    await Promise.all([visit(), nativeCallback(run, 'music', { action: 'search', query: '雨天' }, 'music')]);
    await visit(); // DSH replay must not create a second workbench step.
    await nativeCallback(run, 'bilibili_video', { action: 'search', keyword: '雪山', page: 2 });
    return '完成';
  }, {
    browserTool: async (_scope, _input, _signal, observer) => {
      browser();
      observer?.page(frame, 'page-1');
      await pending;
      return { value: { tabId: 'page-1', page: { title: '网页', url: 'https://example.org/path?secret=private',
        snapshot: { text: 'private', elements: [{ value: 'private' }] } } } };
    },
    musicTool: async (_scope, input, _signal, _check, observer) => {
      if (input.action === 'status') return {};
      const value = { items: [{ id: '42', name: '雨天', artists: ['乐队'], access: 'vip', coverUrl: 'https://p2.music.126.net/a.png' }], kind: 'songs', total: 30 };
      observer?.results(value);
      await pending;
      return value;
    },
    videoTool: async () => ({ result: { items: [{ title: '雪山风景', video: 'BV1B7411m7LV', url: 'javascript:private' }] } }),
  });
  try {
    const { service } = fixture;
    const room = (await service.handle({ type: 'state' })).snapshot!.conversations.find(room => room.kind === 'direct')!.id;
    for (const appId of ['music', 'browser', 'video'] as const) await service.handle({ type: 'app.connect', conversationId: room, appId });
    const reply = await service.handle({type:'message.send', conversationId:room, requestId:'show-apps', content:'查找'});
    const messageId = reply.replyMessageIds![0]!;
    const read = async () => (await service.handle({type:'state',surface:'chat',conversationId:room})).snapshot!.messages.find(m => m.id === messageId)!;
    await waitNative(() => browser.mock.calls.length === 1);
    const current = await read();
    const step = current.appSteps!.find(row => row.app === 'browser')!;
    expect(step).toMatchObject({status:'running', tabId:'page-1', subject:'example.org'});
    const request = {type:'app.frame',conversationId:room,messageId,stepId:step.id,large:true} as const;
    expect(botRequestSchema.safeParse({...request,tabId:'other'}).success).toBe(false);
    expect(await service.handle(request)).toMatchObject({ok:true, appFrame: 'data:image/jpeg;base64,AAA'});
    expect((await service.handle({...request,conversationId:'another-room'})).ok).toBe(false);
    expect((await service.handle({...request,stepId:crypto.randomUUID()})).ok).toBe(false);
    expect(frame).toHaveBeenCalledOnce();
    const music = (await read()).appSteps!.find(row => row.app === 'music');
    expect(music).toMatchObject({status:'running', total:30, items:[{title:'雨天',subtitle:'乐队',access:'vip',trackId:'42'}]});
    resolve();
    await waitNative(() => service.store.getMessage(messageId)?.status === 'sent');
    const done = await read();
    expect(done.appSteps).toHaveLength(3);
    expect(done.appSteps?.every(item => item.status === 'done')).toBe(true);
    expect(done.appSteps?.at(-1)).toMatchObject({ page:2, subject:'雪山', items:[{ title:'雪山风景',url:'https://www.bilibili.com/video/BV1B7411m7LV' }] });
    expect(browser).toHaveBeenCalledOnce();
    expect(done.content).toBe('完成');
    expect(JSON.stringify(done.appSteps)).not.toMatch(/private|base64/);
    expect(service.store.getMessage(messageId)).not.toHaveProperty('appSteps');
    expect((await service.handle(request)).ok).toBe(false);
  } finally { resolve(); await fixture.close(); }
});

it('does not leave failed or revoked tool activity running or echo the raw error', async () => {
  const started = vi.fn();
  const fixture = await nativeServiceFixture(async run => {
    await nativeCallback(run,'bilibili_video',{action:'search',keyword:'星空'});
    await nativeCallback(run,'browser',{action:'tabs'});
    return '结束';
  }, {
    videoTool: async () => { throw Error('需要登录 secret'); },
    browserTool: async (_scope, _input, signal) => {
      started();
      return new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(Error('secret'))));
    },
  });
  try {
    const {service} = fixture;
    const room = (await service.handle({type:'state'})).snapshot!.conversations.find(room => room.kind === 'direct')!.id;
    for (const appId of ['browser','video'] as const) await service.handle({type:'app.connect',conversationId:room,appId});
    const reply = await service.handle({type:'message.send',conversationId:room,requestId:'detach',content:'测试'});
    const id = reply.replyMessageIds![0]!;
    await waitNative(() => started.mock.calls.length === 1);
    await service.handle({type:'app.detach',conversationId:room,appId:'browser'});
    await waitNative(() => service.store.getMessage(id)?.status === 'sent');
    const message = (await service.handle({type:'state',conversationId:room})).snapshot!.messages.find(m => m.id === id)!;
    expect(message.appSteps).toMatchObject([{status:'failed',problem:'access'}, {status:'cancelled'}]);
    expect(JSON.stringify(message.appSteps)).not.toContain('secret');
  } finally { await fixture.close(); }
});

function projected(app: BotAppId, name: string, args: Record<string,unknown>, result: unknown) {
  const call: BotToolCall = {callId:'id',laneId:'lane',eventId:'event',name,args};
  const step = appStep('s',app,call,1);
  return {...step, ...appResults(step,call,result)};
}
it('projects MCP asset thumbnails and Box results without exposing arbitrary payloads', () => {
  const assets = projected('asset-manager','asset_manager',{action:'call',name:'worldlinebox_asset_search',arguments:{libraryId:'lib',query:'海'}},
    { structuredContent: { result: { total: 120, items: [
      {assetId:'a',displayName:'海岸',mediaType:'image',thumbnailArtifactId:'thumb',path:'secret'},
      {assetId:'b',displayName:'海风',mediaType:'image',previewKind:'source',previewRevisionId:'r1'},
      {assetId:'c',displayName:'海报',thumbnailArtifactId:'../secret'},
    ] } } });
  expect(assets).toMatchObject({subject:'海', action:'asset_search',total:120,items:[
    {title:'海岸',cover:'worldlinebox://preview/lib/thumb'}, {title:'海风',cover:'worldlinebox://source/lib/b?revision=r1'}, {title:'海报'},
  ]});
  const box = projected('box','companion_directory',{query:'伙伴'},{items:[{name:'伙伴甲',device:'本机',prompt:'secret'}]});
  expect(box.items).toMatchObject([{title:'伙伴甲',subtitle:'本机'}]);
  const form = projected('browser','browser',{action:'fill',text:'secret',ref:'e1'},{tabId:'t',result:{value:'secret'}});
  expect(JSON.stringify({assets,box,form})).not.toContain('secret');
});
