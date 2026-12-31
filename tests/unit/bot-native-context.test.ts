import {expect,it} from 'vitest';
import {botContextOccupancy,botNativeContextSchema,type BotDshContextEntry} from '../../src/shared/companion-native-context';
const bridgePath='../../resources/dsh-bridge/index.js';
const {nativeContextSample,nativeContextTimeline}=await import(bridgePath);
it('uses the exact native projected occupancy, independently of heuristic composition and lifetime expenditure',()=>{
  const sample=botNativeContextSchema.parse(nativeContextSample('native-session',{kind:'sequenced',asOfSeq:42,values:{contextPressure:{pressureTokens:32000,projectedTokens:6000,contextWindow:128000},contextBreakdown:{systemTokens:120,toolsTokens:21500,messageTokens:477000},tokenUsage:{uncachedInputTokens:500000,cacheReadTokens:900000,cacheWriteTokens:100000,outputTokens:80000}}}));
  expect(botContextOccupancy(sample)).toEqual({tokens:6000,capacity:128000,percent:5});expect(sample.breakdown?.messageTokens).toBe(477000);expect(sample.usage?.cacheReadTokens).toBe(900000);expect(sample.asOfSeq).toBe(42);
});
it('does not invent capacity, pressure or a zero reading before the provider reports them',()=>{
  expect(botContextOccupancy(botNativeContextSchema.parse(nativeContextSample('s',null)))).toBeUndefined();
  expect(botContextOccupancy(botNativeContextSchema.parse(nativeContextSample('s',{kind:'sequenced',values:{contextPressure:{contextWindow:128000}}})))).toBeUndefined();
  expect(botContextOccupancy(botNativeContextSchema.parse(nativeContextSample('s',{kind:'sequenced',values:{contextPressure:{pressureTokens:0,contextWindow:128000}}})))?.percent).toBe(0);
});
it('forwards only public numeric projections and distinguishes migration hints from an exact sequenced reading',()=>{
  const value=nativeContextSample('s',{kind:'migration-required',values:{contextPressure:{pressureTokens:30,contextWindow:100,apiKey:'SECRET'},contextBreakdown:{systemTokens:1,toolsTokens:2,messageTokens:3,prompt:'SECRET'},tokenUsage:{uncachedInputTokens:1,cacheReadTokens:2,cacheWriteTokens:3,outputTokens:4},configuration:{token:'SECRET'}}});
  expect(JSON.stringify(value)).not.toContain('SECRET');expect(botNativeContextSchema.parse(value).state).toBe('migration-required');expect(value).not.toHaveProperty('asOfSeq');
});
it('projects the native event order into readable diary, topic and message entries without exposing envelope secrets',()=>{
  const value=nativeContextTimeline([
    {seq:10,time:'2026-12-30T19:40:00.000Z',type:'user/message',data:{source:{kind:'runtime-context',form:'snapshot',sections:[
      {name:'vcp-memory',text:'今天用户在整理桌面。'}, {name:'topic-bootstrap',text:'当前话题是播放之前的歌曲。'},
    ]},message:{content:[{type:'text',text:'snapshot'}]}}},
    {seq:11,time:'2026-12-30T19:41:00.000Z',type:'user/message',data:{source:{kind:'worldlinebox-bot'},message:{content:[{type:'text',text:JSON.stringify({message:{content:'请继续播放'},topicBootstrap:'播放器当前停在副歌。',privateBriefs:'apiKey=SECRET'})}]}}},
    {seq:12,time:'2026-12-30T19:42:00.000Z',type:'assistant/message',data:{message:{content:[{type:'text',text:'好的，我继续播放。'}]}}},
  ],'wlb-bot-test','2026-12-31T01:00:00.000Z');
  expect(value.state).toBe('ready');expect(value.entries.map((entry:BotDshContextEntry)=>entry.kind)).toEqual(['daily-experience','topic-context','topic-context','message','message']);
  expect(value.entries.find((entry:BotDshContextEntry)=>entry.sequence===11)?.role).toBe('context');
  expect(new Set(value.entries.map((entry:BotDshContextEntry)=>entry.id)).size).toBe(value.entries.length);expect(JSON.stringify(value)).not.toContain('SECRET');
});
it('keeps DSH message, injection and tool events in seq order and converts millisecond injection times',()=>{
  const time=Date.parse('2026-12-31T01:02:03.456Z');
  const value=nativeContextTimeline([
    {seq:20,time,type:'system/message',data:{message:{content:'系统规则'}}},
    {seq:21,time,type:'developer/message',data:{source:{kind:'skill-invocation',name:'日常经历'},message:{content:'今天用户整理了桌面。'}}},
    {seq:22,time,type:'user/message',data:{source:{kind:'user'},message:{content:'请继续播放'}}},
    {seq:23,time,type:'tool/call',data:{name:'bilibili_video',arguments:'{"action":"play","video":"BV1"}',callId:'call-1'}},
    {seq:24,time,type:'tool/result',data:{message:{toolCallId:'call-1',content:[{type:'text',text:'已开始播放'}]}}},
    {seq:25,time,type:'assistant/message',data:{message:{content:'已经播放了。'}}},
    {seq:26,time,type:'request/header',data:{header:{config:{model:'deepseek-flash'},tools:[{name:'bilibili_video'}]}}},
  ],'native-order-test','2026-12-31T02:00:00.000Z');
  expect(value.entries.map((entry:BotDshContextEntry)=>entry.eventType)).toEqual([
    'system/message','developer/message','user/message','tool/call','tool/result','assistant/message','request/header',
  ]);
  expect(value.entries.every((entry:BotDshContextEntry)=>entry.at==='2026-12-31T01:02:03.456Z')).toBe(true);
  expect(value.entries.find((entry:BotDshContextEntry)=>entry.eventType==='tool/call')?.text).toContain('bilibili_video');
  expect(value.entries.find((entry:BotDshContextEntry)=>entry.eventType==='request/header')?.text).toContain('deepseek-flash');
});
