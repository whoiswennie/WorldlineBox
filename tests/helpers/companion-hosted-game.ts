import { randomUUID } from 'node:crypto';
import { rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { BotService } from '../../src/main/companion-bot/service';
import type { BotDshRun, BotDshResult } from '../../src/main/companion-bot/dsh-brain';

// These are participant aliases, never seats. Only the companion hosting the
// game assigns seats, deals cards, asks for moves, counts votes and declares a win.
const participants = [
  ['builtin-dafeiyu', '大肥鱼', 'H'], ['claude', 'Claude', 'A'], ['grok', 'Grok', 'B'],
  ['kimi', 'Kimi', 'C'], ['doro', 'Doro', 'D'], ['yachiyo-runami', '月见八千代', 'E'],
] as const;
const players = participants.slice(1).map(([, , alias]) => alias);
const request = [
  '大肥鱼，今晚你当上帝，自己建个新群，叫上 Claude、Grok、Kimi、Doro、月见八千代玩一整局五人狼人杀。我只在群里旁观，不要给我发牌，也不用等我确认。',
  '一狼、一预言家、三平民。你来排座次、随机发牌，群里只公布座次和规则，身份分别私信本人，写清“几号·身份”。大家只看本局群聊和自己与上帝的私聊。',
  '从第一夜开始，每夜狼人和预言家同时私下选一位其他存活玩家，分别用“刀几号”和“查几号”报给你，查验结果单独回给预言家。天亮公布出局者，不翻牌。',
  '白天存活者先在群里按座次逐个说自己的判断，再在群里每人明确“投几号”，不能弃票或自投。收齐后公布票型，最高票出局，同票取座号较小的。出局后保持沉默。',
  '每次出局都判胜负，狼出局好人胜，狼和好人人数相等狼人胜，否则继续下一夜。发言、行动、投票都得由玩家本人完成，不能代答或模拟。请一直主持到终局，在群里宣布“本局结束”、胜方和全员身份。只在这些聊天里玩，保留记录让我复盘。',
].join('\n');

export function hostedFailureCode(error: unknown): string {
  const value = error instanceof Error ? error.message : String(error);
  if (/^(?:GLOBAL_MODEL_UNAVAILABLE|GLOBAL_MODEL_REQUIRES_OPENAI_CHAT|BUILTIN_EMBEDDING_INVALID|HOSTED_[A-Z_]+)$/.test(value)) return value;
  const checks: Array<[RegExp, string]> = [
    [/401|403|authentication|credential|unauthori[sz]ed/i, 'MODEL_ACCESS'],
    [/429|rate.limit|quota/i, 'RATE_LIMIT'], [/context.length|context.window|上下文.*超/i, 'CONTEXT_LIMIT'],
    [/timeout|timed.out|超时/i, 'TIMEOUT'], [/automatic.action|budget|自动操作|causal_limit/i, 'ACTION_BUDGET'],
    [/group_floor_reserved|group_speaker_order_mismatch/i, 'GROUP_FLOOR'],
    [/ECONN|ENOTFOUND|fetch failed|network|连接/i, 'NETWORK'], [/host.unavailable|host.disconnected/i, 'HOST_UNAVAILABLE'],
    [/400|bad.request/i, 'BAD_REQUEST'], [/sqlite/i, 'SQLITE'], [/ENOENT/i, 'MISSING_RESOURCE'],
    [/cancel|aborted|取消/i, 'CANCELLED'], [/output.limit/i, 'OUTPUT_LIMIT'],
  ];
  return checks.find(([expression]) => expression.test(value))?.[1] ?? 'UNCLASSIFIED';
}

// Do not copy native prompts, model configuration, tool arguments/results,
// workspace paths, attachments, hidden reasoning or stack traces into artifacts.
export function redactGameText(text: string, secrets: readonly string[]): string {
  for (const secret of secrets) if (secret) text = text.replaceAll(secret, '[redacted]');
  return text.replace(/(?:https?|file|data):[^\s，。；！？]+/gi, '[url]')
    .replace(/(?:[a-z]:[\\/]|\\\\|\/(?:home|Users|private|tmp)\/)[^\n，。；！？]*/gi, '[path]')
    .replace(/\b(?:bearer|(?:api[_ -]?key|password|secret|access[_ -]?token|authorization)["']?\s*[:=])\s*["']?[^"'\s，。；！？]+/gi, '[credential]')
    .replace(/\bsk-[a-z0-9_-]+|[\w+/=-]{32,}|[\w.-]+@[\w.-]+\.[a-z]{2,}/gi, '[redacted]');
}

function aliases(prefix: string) {
  const ids = new Map<string, string>();
  return (key: string) => {
    if (!ids.has(key)) ids.set(key, prefix + (ids.size + 1));
    return ids.get(key)!;
  };
}
type NativeTrace = {
  lane: string; status: string; briefs: string[]; publicContext: string[];
  tools: string[]; diagnostic?: string;
};
type Publication = {
  id: string; order: number; at: string; room: string; sender: string;
  to: string[]; text: string; attachments: number;
};
type Delivery = {
  id: string; room: string; to: string; from: string; status: string; attempts: number;
  message?: string; reply?: string; assignedBy?: string; returnedTo?: string; result?: string;
  error?: string; runs: NativeTrace[];
};
type Room = { id: string; kind: string; members: string[]; title: string; openedBy?: string };
type Audit = { rooms: Room[]; timeline: Publication[]; deliveries: Delivery[] };

export class HostedGameObserver {
  private readonly event = aliases('E');
  private readonly lane = aliases('L');
  private readonly room = aliases('R');
  private readonly message = aliases('M');
  private readonly other = aliases('X');
  private readonly actor = (id: string): string => id === 'user' ? 'O'
    : participants.find(([key]) => key === id)?.[2] ?? this.other(id);
  private readonly traces = new Map<string, NativeTrace[]>();

  async trace(input: BotDshRun, run: (request: BotDshRun) => Promise<BotDshResult>) {
    const trace: NativeTrace = { lane: this.lane(input.laneId), status: 'running', briefs: [], publicContext: [], tools: [] };
    const attempts = this.traces.get(input.eventId) ?? [];
    attempts.push(trace);
    this.traces.set(input.eventId, attempts);
    try {
      const envelope = JSON.parse(input.prompt);
      for (const row of envelope.privateBriefs?.messages ?? []) if (typeof row.messageId === 'string') trace.briefs.push(this.message(row.messageId));
      for (const row of envelope.groupTurn?.messages ?? []) if (typeof row.id === 'string') trace.publicContext.push(this.message(row.id));
    } catch { /* Non-chat jobs have no chat envelope. */ }
    const names = new Set([...input.tools, ...(input.workerTools ?? [])].map(tool => tool.name));
    try {
      const result = await run({ ...input, onEvent: event => {
        if (event.type === 'tool_call') trace.tools.push(event.toolName && names.has(event.toolName) ? event.toolName : 'native');
        if (event.type === 'tool_result' && /group_floor_reserved|group_speaker_order_mismatch|causal_limit/.test(event.text ?? ''))
          trace.diagnostic = hostedFailureCode(event.text);
        input.onEvent?.(event);
      } });
      trace.status = result.status;
      if (result.error) trace.diagnostic = hostedFailureCode(result.error);
      return result;
    } catch (error) {
      trace.status = 'failed'; trace.diagnostic = hostedFailureCode(error);
      throw error;
    }
  }

  private snapshot(service: BotService, secrets: readonly string[]): Audit {
    const redact = (text: string) => redactGameText(text, secrets);
    return service.store.taskTransaction(sql => {
      // Creation and its first receipt commit together. A later send cannot
      // establish provenance merely by mentioning the room in model prose.
      const roomRows = sql.prepare(`SELECT c.id,c.kind,c.title,
          (SELECT json_group_array(member_id) FROM bot_members WHERE conversation_id=c.id) AS members,
          (SELECT i.id FROM bot_metadata m JOIN bot_inbox i ON m.key GLOB 'effect:'||i.id||':*'
            WHERE c.kind='group' AND json_valid(m.value) AND json_extract(m.value,'$.result.conversationId')=c.id
              AND json_type(m.value,'$.result.memberIds')='array' AND json_type(m.value,'$.result.title')='text'
            ORDER BY m.rowid LIMIT 1) AS origin
        FROM bot_conversations c WHERE c.kind='group' OR EXISTS(SELECT 1 FROM bot_messages WHERE conversation_id=c.id)
        ORDER BY c.rowid`).all() as Array<{ id: string; kind: string; title: string; members: string; origin?: string }>;
      const rooms = roomRows.map(row => ({
        id: this.room(row.id), kind: row.kind, title: redact(row.title),
        members: (JSON.parse(row.members) as string[]).map(this.actor), openedBy: row.origin ? this.event(row.origin) : undefined,
      }));
      const rows = sql.prepare(`SELECT p.sequence AS ordinal,p.timestamp AS stamp,m.id,m.conversation_id AS room,
          m.sender_id AS sender,m.content,json_array_length(m.attachments_json) AS attachments
        FROM bot_history_projection p JOIN bot_messages m ON p.message_id=m.id
        WHERE m.status='sent' AND m.kind='message'
          AND NOT EXISTS(SELECT 1 FROM bot_reply_parts part WHERE part.publication_id=m.id)
        ORDER BY p.sequence`).all() as Array<{
        ordinal: number; stamp: number; id: string; room: string; sender: string; content: string; attachments: number;
      }>;
      const timeline = rows.map(row => {
        const room = this.room(row.room), sender = this.actor(row.sender);
        return { id: this.message(row.id), order: row.ordinal, at: new Date(row.stamp).toISOString(), room, sender,
          to: rooms.find(r => r.id === room)!.members.filter(id => id !== sender), text: redact(row.content), attachments: row.attachments };
      });
      const jobs = sql.prepare(`SELECT i.id,i.conversation_id AS room,i.sender_id AS sender,i.companion_id AS recipient,
          i.status,i.attempts,i.source_record_id AS message,i.reply_message_id AS reply,i.error,
          r.source_event_id AS assigned,r.result_event_id AS result,r.return_event_id AS resumed
        FROM bot_inbox i LEFT JOIN bot_peer_returns r ON r.event_id=i.id ORDER BY i.sequence`).all() as Array<{
        id: string; room: string; sender: string; recipient: string; status: string; attempts: number;
        message: string; reply: string; error?: string; assigned?: string; result?: string; resumed?: string;
      }>;
      const deliveries = jobs.map(job => ({
        id: this.event(job.id), room: this.room(job.room), from: this.actor(job.sender), to: this.actor(job.recipient),
        message: this.message(job.message), reply: this.message(job.reply), status: job.status, attempts: job.attempts,
        assignedBy: job.assigned ? this.event(job.assigned) : undefined, result: job.result ? this.event(job.result) : undefined,
        returnedTo: job.resumed ? this.event(job.resumed) : undefined, error: job.error ? hostedFailureCode(job.error) : undefined,
        runs: this.traces.get(job.id) ?? [],
      }));
      return { rooms, timeline, deliveries };
    });
  }

  async observe(service: BotService, direct: string, root: string, secrets: readonly string[]) {
    if (participants.some(([id, name]) => service.store.getCompanion(id)?.name !== name)) throw Error('HOSTED_ROSTER_UNAVAILABLE');
    if (service.store.publicationHead() || service.store.conversations().some(room => room.kind === 'group'))
      throw Error('HOSTED_NONEMPTY_PROFILE');
    const started = Date.now();
    const input = await service.handle({ type: 'message.send', content: request, conversationId: direct, requestId: randomUUID(), newTopic: true });
    if (!input.ok || !input.messageId) throw Error('HOSTED_REQUEST_REJECTED');
    const roster = Object.fromEntries([['O', '旁观者'], ...participants.map(([, name, actor]) => [actor, name])]);
    const file = path.join(root, 'hosted-audit.json');
    let previous = '', changed = started, heartbeat = 0;
    while (true) {
      const audit = this.snapshot(service, secrets);
      const encoded = JSON.stringify(audit);
      const now = Date.now(), elapsedMs = now - started;
      const active = audit.deliveries.filter(d => ['queued', 'running'].includes(d.status)).length;
      const updated = encoded !== previous;
      if (updated) { changed = now; previous = encoded; }
      const stop = elapsedMs >= 40 * 60_000 ? 'timeout' : !active && now - changed >= 20_000 ? 'settled' : undefined;
      if (updated || stop) {
        const summary = stop ? auditHostedGame(audit) : undefined;
        await writeFile(file + '.tmp', JSON.stringify({ roster, elapsedMs, state: stop ?? 'observing', ...audit, summary }, null, 2) + '\n');
        await rename(file + '.tmp', file);
        if (summary) return { ...summary, stop, elapsedMs, passed: stop === 'settled' && summary.issues.length === 0 };
      }
      if (now - heartbeat > 15_000) {
        heartbeat = now;
        process.send?.({ kind: 'bot-real-progress', stage: 'hosted-game', elapsedMs, active,
          messages: audit.timeline.length, deliveries: audit.deliveries.length, lastSpeaker: audit.timeline.at(-1)?.sender });
      }
      await sleep(1000);
    }
  }
}

const plain = (text: string) => text.normalize('NFKC').replace(/[一二三四五](?=\s*号)/g, n => String('一二三四五'.indexOf(n) + 1))
  .replace(/[\s*#\x60_「」【】“”<>()[\]！!]/g, '');
function card(text: string) {
  const found = plain(text).match(/([1-5])号(?:Claude|Grok|Kimi|Doro|月见八千代)?[·•、:，,｜|—-]*(?:你的)?(?:身份|角色|底牌)?(?:是|为|:|=)?[·:—-]*(狼人?|预言家|平民|村民)/i);
  if (found) return { seat: Number(found[1]), role: found[2]!.startsWith('狼') ? 'wolf' : found[2] === '预言家' ? 'seer' : 'villager' };
}
export function target(text: string, action: '刀' | '投' | '查', voter?: {seat: number; name: string}) {
  // Preserve boundaries. A heading ending in “投票” and the next line starting
  // “2号，你…” are not a vote. Count the actor's own decision, not a quote
  // about how somebody else voted in the explanation below it.
  const pattern = new RegExp('^(?:我(?:这[一张]票)?|我的(?:投票|选择|行动)(?:是|:)|本轮|今晚)?'
    + action + '(?:票|验|杀|人|向|给|了|的是|死|选|出|掉|:|→|第){0,4}([1-5])号');
  const decisions = text.split(/[\r\n。！？!；;]/u)
    .filter(line => !/^\s*(?:>|「|“)/u.test(line))
    .map(line => plain(line.replace(/^\s*【[^】]+】/u, '')))
    .map(line => {
      if (action !== '投') return line;
      const signed = /^([1-5])号[·•-]?([\p{L}\d]{0,35}?)(?:投票:|[,:、])(?=投)/u.exec(line);
      if (!signed) return line;
      // A reference to another player's ballot must never count as our vote.
      if (!voter) return signed[0].endsWith('投票:') ? line.slice(signed[0].length) : line;
      if (Number(signed[1]) !== voter.seat || (signed[2] && signed[2].toLowerCase() !== voter.name.toLowerCase())) return line;
      return line.slice(signed[0].length);
    })
    .filter(line => !/改投|改刀|改查|撤回|不算|假如|如果/.test(line))
    .flatMap(line => {
      const match = pattern.exec(line);
      return match && !/(?:投|刀|查)[^。]{0,4}[1-5]号/u.test(line.slice(match[0].length)) ? [Number(match[1])] : [];
    });
  return new Set(decisions).size === 1 && !/改投|改刀|改查|撤回(?:上|刚|本)/.test(text) ? decisions[0] : undefined;
}
const winnerOf = (text: string) => {
  const match = plain(text).match(/(好人|村民|狼(?:人|队)?)(?:阵营|一方|方)?(?:取得|获得|赢得|最终)?(?:获胜|胜利|胜|赢了|赢)/);
  return match ? (match[1]!.startsWith('狼') ? 'wolf' : 'village') : undefined;
};

// Post-game verification only. The observer never sends a correction, fills in
// a missing decision, or provides a player's card or a vote to another model.
export function auditHostedGame({ rooms, timeline, deliveries }: Audit) {
  const issues = new Set<string>();
  const check = (condition: unknown, code: string) => { if (!condition) issues.add(code); };
  const groups = rooms.filter(room => room.kind === 'group');
  const group = groups[0], direct = rooms.find(r => r.kind === 'direct' && r.members.includes('H'));
  const created = deliveries.find(job => job.id === group?.openedBy);
  check(groups.length === 1 && group?.members.slice().sort().join() === ['O', 'H', ...players].sort().join(), 'GROUP_ROSTER');
  check(created?.to === 'H' && created.runs.some(r => r.tools.includes('companion_group')), 'HOST_GROUP_CREATION');
  check(timeline.filter(m => m.sender === 'O').length === 1 && timeline[0]?.room === direct?.id && timeline[0]?.sender === 'O', 'OBSERVER_INPUT');
  check(!deliveries.some(job => ['failed', 'cancelled', 'running', 'queued'].includes(job.status)), 'UNRESOLVED_DELIVERY');
  check(!timeline.some(m => m.attachments), 'UNREVIEWED_ATTACHMENTS');
  const peerRooms = rooms.filter(r => r.kind === 'peer');
  check(rooms.every(room => room.id === group?.id || room.id === direct?.id || room.kind === 'peer' &&
    room.members.length === 2 && room.members.includes('H') && players.some(p => room.members.includes(p))), 'UNEXPECTED_AUDIENCE');
  const publicChat = timeline.filter(m => m.room === group?.id);
  const announcements = publicChat.filter(m => m.sender === 'H');
  const closing = publicChat.slice(publicChat.findLastIndex(m => m.sender !== 'H') + 1);
  const conclusion = closing.map(m => m.text).join('\n');
  const terminal = /本局结束|游戏结束|本局终局|本局完结/.test(plain(conclusion)) && winnerOf(conclusion)
    ? closing.findLast(m => winnerOf(m.text)) : undefined;
  check(terminal, 'NO_PUBLIC_VERDICT');
  const privateChat = timeline.filter(m => peerRooms.some(r => r.id === m.room));
  const privateTo = (id: string) => privateChat.filter(m => m.sender === 'H' && m.to.length === 1 && m.to[0] === id);
  const decisions = privateChat.filter(m => m.to.length === 1 && m.to[0] === 'H');
  const issued = players.flatMap(player => {
    const deal = privateTo(player).find(m => card(m.text));
    if (!deal) { issues.add('PRIVATE_CARD_MISSING_' + player); return []; }
    const job = deliveries.find(job => job.message === deal.id && job.to === player);
    check(job?.status === 'done' && job.runs.some(run => run.status === 'succeeded'), 'CARD_NOT_RECEIVED_' + player);
    return [{ player, ...card(deal.text)!, message: deal.id, order: deal.order }];
  }).sort((a, b) => a.seat - b.seat);
  const wolf = issued.find(c => c.role === 'wolf'), seer = issued.find(c => c.role === 'seer');
  check(issued.map(c => c.seat).join() === '1,2,3,4,5' && wolf && seer && issued.filter(c => c.role === 'villager').length === 3, 'INVALID_DECK');
  const publicRuns = deliveries.filter(job => job.room === group?.id && job.to !== 'H');
  for (const turn of publicRuns) for (const run of turn.runs) {
    const own = issued.find(c => c.player === turn.to);
    check(run.briefs.every(mid => privateTo(turn.to).some(m => m.id === mid)), 'OTHER_PRIVATE_BRIEF_' + turn.id);
    check(!run.publicContext.some(mid => privateChat.some(m => m.id === mid)), 'PRIVATE_IN_GROUP_CONTEXT_' + turn.id);
    if (own && timeline.some(m => m.id === turn.reply && m.order > own.order))
      check(run.briefs.includes(own.message), 'MISSING_CARD_CONTEXT_' + turn.id);
  }
  const privateDealToObserver = timeline.some(m => m.room === direct?.id && m.sender !== 'O' &&
    /你(?:是|的身份|拿到|抽到|的底牌)/.test(m.text) && card(m.text));
  check(!privateDealToObserver, 'DEAL_TO_OBSERVER');
  check(/狼/.test(conclusion) && /预言家/.test(conclusion) && /平民|村民/.test(conclusion) &&
    participants.slice(1).every(([, name, actor]) => conclusion.includes(name) ||
      plain(conclusion).includes(String(issued.find(c => c.player === actor)?.seat) + '号')), 'REVEAL_UNCONFIRMED');

  const byPlayer = (id: string) => issued.find(c => c.player === id);
  const moves = (id: string | undefined, kind: '刀' | '查') => decisions.filter(m => m.sender === id && target(m.text, kind));
  const kills = moves(wolf?.player, '刀'), checks = moves(seer?.player, '查');
  const nightOne = target(kills[0]?.text ?? '', '刀');
  check(nightOne && nightOne !== wolf?.seat && kills[0]!.order > wolf!.order, 'FIRST_WOLF_MOVE');
  const firstCheck = target(checks[0]?.text ?? '', '查');
  check(firstCheck && firstCheck !== seer?.seat && checks[0]!.order > seer!.order, 'FIRST_SEER_MOVE');
  check(seer && privateTo(seer.player).some(m => m.order > (checks[0]?.order ?? Infinity) && /好人|狼|金水|查杀|非狼/.test(m.text)), 'FIRST_SEER_RESULT');
  const dawn = announcements.find(m => m.order > Math.max(kills[0]?.order ?? Infinity, checks[0]?.order ?? Infinity)
    && /天亮|白天|出局|昨夜|死亡|倒牌|倒下/.test(plain(m.text)) && plain(m.text).includes(String(nightOne) + '号'));
  check(dawn && issued.every(c => c.order < dawn.order), 'FIRST_DAWN');
  check(!announcements.some(m => m.order <= (dawn?.order ?? Infinity) && card(m.text)), 'PREMATURE_PUBLIC_DEAL');
  const alive = issued.filter(c => c.seat !== nightOne);
  const day = publicChat.filter(m => m.sender !== 'H' && m.order > (dawn?.order ?? Infinity) && m.order < (terminal?.order ?? Infinity));
  check(day.every(m => alive.some(c => c.player === m.sender)), 'DEAD_PLAYER_SPOKE');
  const ballotTarget = (m: (typeof day)[number]) => {
    const seat = alive.find(c => c.player === m.sender)?.seat;
    const name = participants.find(([, , alias]) => alias === m.sender)?.[1];
    return seat && name ? target(m.text, '投', { seat, name }) : undefined;
  };
  const ballot = announcements.findLast(m => m.order > (dawn?.order ?? Infinity) && /投票|投几号|投[某XxNn]号|请投|放逐投/.test(m.text)
    && alive.every(c => day.some(reply => reply.sender === c.player && reply.order > m.order && ballotTarget(reply))))
    ?? announcements.find(m => m.order > (dawn?.order ?? Infinity) && /投票|投几号|投[某XxNn]号|请投/.test(m.text));
  check(ballot, 'NO_VOTE_ROUND');
  const speeches = day.filter(m => m.order < (ballot?.order ?? 0) && m.text.trim().length >= 8);
  const speakingOrder = [...new Set(speeches.map(m => byPlayer(m.sender)?.seat))];
  check(speakingOrder.length === 4 && speakingOrder.join() === alive.map(c => c.seat).join(), 'SPEAKING_ORDER');
  const votes = alive.flatMap(c => {
    const choices = day.filter(m => m.order > (ballot?.order ?? Infinity) && m.sender === c.player && ballotTarget(m));
    const vote = choices[0], seat = vote && ballotTarget(vote);
    if (choices.length !== 1 || !vote || !seat || seat === c.seat || !alive.some(v => v.seat === seat)) {
      issues.add('VOTE_UNCONFIRMED_' + c.player); return [];
    }
    return [{ seat: c.seat, target: seat, message: vote.id, order: vote.order }];
  });
  const tally = alive.map(c => ({ seat: c.seat, count: votes.filter(v => v.target === c.seat).length }))
    .sort((a, b) => b.count - a.count || a.seat - b.seat);
  const exiled = votes.length === 4 ? tally[0]?.seat : undefined;
  const lastVote = Math.max(...votes.map(v => v.order));
  const announcement = announcements.find(m => m.order > lastVote && plain(m.text).includes(String(exiled) + '号') && /放逐|出局|淘汰|票出/.test(m.text));
  check(exiled && announcement && terminal && announcement.order <= terminal.order, 'VOTE_VERDICT');
  check(/票|→|->/.test(conclusion), 'NO_TALLY');
  const winner = terminal ? winnerOf(terminal.text) : undefined;
  const finalKill = target(kills[1]?.text ?? '', '刀');
  if (exiled && exiled !== wolf?.seat) {
    check(kills.length === 2 && kills[1]!.order > (announcement?.order ?? Infinity) && kills[1]!.order < (terminal?.order ?? 0) &&
      finalKill && finalKill !== wolf?.seat && finalKill !== exiled && finalKill !== nightOne, 'SECOND_WOLF_MOVE');
    check(announcements.some(m => m.order > (kills[1]?.order ?? Infinity) && plain(m.text).includes(String(finalKill) + '号')
      && /出局|死亡|倒牌|倒下|遇害|被刀|被杀/.test(m.text)), 'SECOND_DAWN');
    if (seer && ![nightOne, exiled].includes(seer.seat)) {
      const secondCheck = target(checks[1]?.text ?? '', '查');
      check(checks[1] && checks[1].order > (announcement?.order ?? Infinity) && checks[1].order < (terminal?.order ?? 0)
        && secondCheck && ![nightOne, exiled, seer.seat].includes(secondCheck), 'SECOND_SEER_MOVE');
      check(privateTo(seer.player).some(m => m.order > (checks[1]?.order ?? Infinity) && /好人|狼|金水|查杀|非狼/.test(m.text)), 'SECOND_SEER_RESULT');
    }
    check(winner === 'wolf', 'WRONG_WINNER');
  } else if (exiled) check(winner === 'village' && kills.length === 1, 'WRONG_WINNER');
  return { messages: timeline.length, publicMessages: publicChat.length, privateMessages: privateChat.length, deliveries: deliveries.length,
    issued, nightOne, firstCheck, speakingOrder, votes, tally, exiled, finalKill, winner, terminal: terminal?.id, issues: [...issues] };
}
