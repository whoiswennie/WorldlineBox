import { expect, it } from 'vitest';
import type { BotMessage, BotReplyPart, BotTurnEvent } from '../../src/shared/companion-bot';
import { chatTimeline } from '../../src/shared/companion-chat-timeline';
import { chatDisplayOrder } from '../../src/shared/companion-chat-order';

const at = (second: number) => new Date(Date.UTC(2026, 10, 9, 8, 0, second)).toISOString();
const text = (sequence: number): BotReplyPart => ({ kind:'text', id:'p'+sequence, sequence, text:'段落'+sequence });
const position = (n:number, afterSequence:number): BotTurnEvent => ({ kind:'part', id:'p'+n, at:at(n), afterSequence });
const base: BotMessage = {
  id:'reply', eventId:'event', sequence:2, conversationId:'room', senderId:'alice', senderName:'Alice',
  status:'sent', createdAt:at(0), content:'段落1\n\n段落3\n\n段落5', parts:[text(1),text(3),text(5)],
};
const input = (sequence:number): BotMessage => ({ ...base, id:'user'+sequence, sequence, senderId:'user', parts:undefined,
  content:'补充'+sequence, createdAt:at(sequence-1), guidance:true });
const display = (messages:BotMessage[], streams:Record<string,string> = {}) =>
  chatTimeline(chatDisplayOrder(messages,false),streams,'direct').map(row => row.item?.kind === 'progress'
    ? row.item.notes.map(note=>note.text).join(' / ') : row.streamedText ?? row.message.content);

it('protects each boundary between two accepted inputs during streaming and after settlement', () => {
  const reply = { ...base, guidedAfter:{sequence:5,at:at(6)}, turnEvents:[position(1,2),position(3,4),position(5,6)] };
  const prefix = ['段落1','补充3','段落3','补充5'];
  const pending:BotMessage = { ...reply, status:'running', parts:reply.parts!.slice(0,2), turnEvents:reply.turnEvents.slice(0,2), content:'段落3' };
  expect(display([pending,input(3),input(5)], {reply:'段落3'})).toEqual([...prefix,'']);
  expect(display([pending,input(3),input(5)], {reply:'新草稿'})).toEqual([...prefix,'新草稿']);
  expect(display([reply,input(3),input(5)], {reply:'过期草稿'})).toEqual([...prefix,'段落5']);
  expect(reply.parts).toHaveLength(3);
  expect(reply.createdAt).toBe(at(0));
});

it('keeps unrelated queued messages behind a direct reply and interleaves other speakers in a group', () => {
  const reply = { ...base, turnEvents:[position(1,2),position(3,3),position(5,3)] };
  const other = { ...input(3), senderId:'bob', guidance:undefined };
  expect(display([reply, other])).toEqual(['段落1 / 段落3','段落5','补充3']);
  const group = chatTimeline([reply,other],{},'group');
  expect(group.map(row => row.item?.kind ?? row.message.id)).toEqual(['progress','user3','progress','reply']);
  expect(group.map(row => row.at)).toEqual([at(1),at(2),at(3),at(5)]);
});

it('uses native order for old segments without claiming exact times or changing peer transcripts', () => {
  const legacy = { ...base, parts:[text(5),text(1),text(3)] };
  expect(display([legacy])).toEqual(['段落1 / 段落3','段落5']);
  expect(chatTimeline([legacy],{},'direct')[0]?.item).toEqual({kind:'progress',notes:[{text:'段落1'},{text:'段落3'}]});
  expect(chatTimeline([legacy],{},'peer')).toHaveLength(1);
});

it('inserts late replayed text before its successor without moving the answer past another input', () => {
  const recovered = { ...base, guidedAfter: { sequence: 3, at: at(5) }, turnEvents: [
    position(3,2), position(5,4), { ...position(1,6), at: at(20) },
  ] };
  expect(display([recovered,input(3)])).toEqual(['段落1 / 段落3','补充3','段落5']);
  const rows = chatTimeline(chatDisplayOrder([recovered,input(3)],false),{},'direct');
  expect(rows[0]?.item).toMatchObject({kind:'progress',notes:[{text:'段落1',at:undefined},{text:'段落3',at:at(3)}]});
  expect(rows.at(-1)?.at).toBe(at(5));
});
