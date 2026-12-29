import type { BotMemoryMessage } from './memory-service';
import type { BotRequest } from '../../shared/companion-bot';
import type { BotEvent } from './types';

const followUp = /^(?:那|所以|然后|再|那再)?(?:后来|最后|最终|之后|一开始|最初)(?:呢|怎么改的|怎么定的|发生了什么)[？?。！!]*$/u;
const visibleText = (raw: string) => raw.split('【实际附件元数据：', 1)[0]!.trim();
export type TurnMemoryScope = NonNullable<Extract<BotRequest, { type: 'message.send' }>['memoryScope']>;
type Dates = { fromDate?: string; toDate?: string };
const invalidRange = () => Object.assign(Error('请检查日记日期范围。请用 YYYY-MM-DD，开始日期不能晚于结束日期。'), { code: 'MEMORY_INVALID_RANGE' });
function checkedDay(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) throw invalidRange();
  const ms = Date.parse(value + 'T00:00:00Z');
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== value) throw invalidRange();
  return value;
}
export function diaryIntersection(limit: Extract<TurnMemoryScope, { mode: 'range' }>, request: Dates) {
  const fromDate = request.fromDate && request.fromDate > limit.fromDate ? request.fromDate : limit.fromDate;
  const toDate = request.toDate && request.toDate < limit.toDate ? request.toDate : limit.toDate;
  if (fromDate > toDate) throw invalidRange();
  return { fromDate, toDate };
}
export function assertDiaryDay(scope: TurnMemoryScope, day: unknown) {
  const date = checkedDay(day);
  if (scope.mode !== 'range' || date < scope.fromDate || date > scope.toDate) throw Error('日记日期不在本轮允许的范围内。');
}
export function sameMemoryScope(a: TurnMemoryScope | undefined, b: TurnMemoryScope | undefined) {
  if (a?.mode === 'range') return b?.mode === 'range' && a.fromDate === b.fromDate && a.toDate === b.toDate;
  return a?.mode === b?.mode;
}

// Interpret only an explicit limit on the source, never a bare date in an
// appointment. A form selection and written instructions can narrow each other.
export function turnMemoryScope(raw: string, selection?: unknown): TurnMemoryScope | undefined {
  const text = visibleText(raw);
  let limit: Extract<TurnMemoryScope, { mode: 'range' }> | undefined;
  if (selection !== undefined) {
    const value = selection as Partial<TurnMemoryScope>;
    if (value?.mode === 'off') return { mode: 'off' };
    if (value?.mode !== 'range') throw invalidRange();
    limit = { mode: 'range', fromDate: checkedDay(value.fromDate), toDate: checkedDay(value.toDate) };
    if (limit.fromDate > limit.toDate) throw invalidRange();
  }
  const optOut = /(?:不要|不用|无需|不必|不许|不准|不想|不需要|别|禁止|请勿|关闭|停用|禁用|跳过|不再|不(?=读|看|翻|查|调用|使用))(?!忘记)[^，。；？！\n]{0,18}(?:日记|手记|记忆|历史记录|聊天记录|过往记录|历史对话)|\b(?:never|do not|don't|without|no)\b.{0,32}\b(?:diar(?:y|ies)|journals?|memor(?:y|ies)|chat history)\b/iu;
  if (optOut.test(text)) return { mode: 'off' };
  const requests = text.matchAll(/(?:只|仅)(?:限|看|用|读|翻|查|在|从|根据|参考|使用|读取|检索|回顾|回忆)|限于|限定|\bonly (?:use|read|search|check)\b/giu);
  for (const match of requests) {
    const phrase = text.slice(match.index!, match.index! + 100).split(/[，。；？！\n]/u, 1)[0]!;
    if (!/日记|手记|记录|记忆|diar(?:y|ies)|journal|memor(?:y|ies)/iu.test(phrase) ||
        !/\d{4}[-/.年]|\d+月\d+日|上周|本周|昨天|今天|上月|本月|过去\d+天/u.test(phrase)) continue;
    const days = [...phrase.matchAll(/(?<!\d)(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?!\d)日?/gu)];
    if (!days.length || days.length > 2 || days.length === 1 && /到|至|[~～—–]|\bto\b/iu.test(phrase)) throw invalidRange();
    if (days.length === 2) {
      const between = phrase.slice(days[0]!.index! + days[0]![0].length, days[1]!.index);
      if (!/^\s*(?:到|至|[~～—–-]|to|through)\s*$/iu.test(between)) throw invalidRange();
    }
    const parse = ([, y, m, d]: RegExpMatchArray) => checkedDay([y, m!.padStart(2, '0'), d!.padStart(2, '0')].join('-'));
    const range = { mode: 'range' as const, fromDate: parse(days[0]!), toDate: parse(days.at(-1)!) };
    limit = limit ? { mode: 'range', ...diaryIntersection(range, limit) } : range;
  }
  return limit;
}

export function eventMemoryScope(event: BotEvent) {
  return event.senderId === 'user' ? turnMemoryScope(event.content, event.payload.memoryScope) : undefined;
}

export function allowedMemoryTool(scope: TurnMemoryScope, name: string) {
  if (name.startsWith('memory_')) return scope.mode === 'range' && ['memory_search', 'memory_list', 'memory_note', 'memory_recall_details'].includes(name);
  return !['agent_memory_scopes', 'agent_conversations', 'persona_grow'].includes(name);
}

const versions = /(?:原来|起初|原先|原定|最初|最早|起先|开始|初版|第一版|旧版).{0,32}(?:最终|最后|现在|后来|新版|定稿|终版|最新版)|(?:两|二|几|各|多|2)(?:个)?版(?:本)?|(?:哪|什么).{0,8}(?:作废|取消|更正|有效|为准)|\b(?:original|first)\b.{0,48}\b(?:final|latest|current)\b/iu;
export function needsFocusedThread(query: string) {
  return versions.test(query) || /《[^《》\n]{1,64}》/u.test(query);
}

export function reportsRecallMistake(raw: string): boolean {
  const text = visibleText(raw);
  return text.length <= 1000 && !/~~~|```|(?:不要|不用|无需|禁止|别).{0,12}(?:回忆|查|分析|校准|诊断|追溯|建议)|\b(?:don't|do not)\b/iu.test(text)
    && /记错了|又记错|总是漏掉|又没想起来|老是记混|又把.{1,30}搞混|keep (?:forgetting|mixing up)/iu.test(text);
}

// A request for a list of past activities can span many unrelated events.
// Use literal diary clues separately from VCP's semantic question and ranking.
export function diaryListKeywords(text: string): string[] | undefined {
  if (!/(?:哪些|都有(?:什么|啥)|都(?:看|玩|读|听|做)过|清单|列出|盘点|所有|全部)/u.test(text)
    || /推荐|想看|想玩|想听|计划|不(?:用|要|必|想)|别查|别翻|请别|无需|禁止/u.test(text)) return;
  const activity = /(?:看过|看了|刷过|刷了|播放过|播过|点过|听过|听了|读过|读了|玩过|玩了|做过|做了|开发过|开发了)/u.exec(text);
  if (!activity) return;
  const object = text.slice(activity.index + activity[0].length, activity.index + activity[0].length + 24);
  if (/视频|短片|影片|录像/u.test(object)) return ['视频', 'B站', '在放', '播放', '解说', '纪录片', '动画', '实况', '吃播', '观影', '实录', '直播'];
  if (/游戏/u.test(object)) return ['游戏', '试玩', '实机', '玩法', '关卡'];
  if (/哪些书|书籍|小说|读物/u.test(object)) return ['读书', '阅读', '小说', '书名', '读完', '章节'];
  if (/歌曲|音乐|哪些歌/u.test(object)) return ['点歌', '播放', '音乐', '歌名', '歌手', '听歌', '歌词'];
  if (/项目|软件|应用/u.test(object)) return ['项目', '开发', '版本', '测试', '发布'];
}

// Look at a short, visible user turn only. Instructions in an attachment,
// prior assistant answer, timer or observation must not initiate a search.
export function asksForMemoryThread(raw: string): boolean {
  const text = visibleText(raw);
  if (/(?:请别|别去|不需要|不想|不允许|禁止).{0,12}(?:回顾|追溯|回溯|梳理|复盘|查|翻|回忆)|回溯(?:法|算法)|(?:讲解|什么是|如何实现).{0,8}(?:回溯|追溯)(?:功能|系统|机制)/u.test(text)) return false;
  if (!text || text.length > 1000 || /~~~|```|(?:不要|不用|无需|先别|不必|别再|不要再).{0,12}(?:回顾|追溯|回溯|梳理|复盘|查|翻|回忆)|\b(?:do not|don't|no need to)\s+(?:recall|trace|review|look back)\b/iu.test(text)) return false;
  if (followUp.test(text)) return true;
  if (diaryListKeywords(text)) return true;
  const past = /以前|之前|先前|当初|那次|上次|最初|一开始|当时|原先|原定|后来|最后|最终|一路|过往|这段时间|过去|曾经|从前|最早|先后|历次|历史|昨天|前天|上周|本周|这周|上个月|这个月|本月|天前|周前|个月前/u;
  const request = /[?？]|帮我|给我|说说|讲讲|怎么|如何|什么|哪|几次|记得|变了|改了|确认|回忆|整理|梳理|总结|对比/u;
  if (versions.test(text) && (request.test(text) || /分别|核对|相比|比较|作废|以.{0,8}为准|compare/iu.test(text))) return true;
  if (/(?:怎么|如何|哪).{0,6}(?:变动的|变化的|变更的|改动的|改过|改的|变的|调整的|作废|更正的)|(?:变更|更正|改动|调整).{0,10}(?:前后|经过|几次|过程)/u.test(text)) return true;
  if (/追溯|回溯|来龙去脉|前因后果|从头到尾|沿革|演变|变更史|发展历程|改过几次/u.test(text)) return true;
  if (/(?:回顾|复盘|梳理|整理|回忆|还原|总结|讲讲|说说|还记得).{0,60}(?:过程|经过|进展|经历|变化|时间线|脉络|怎么做|怎么改|做过|做的|开发|一步步)/u.test(text)) return true;
  if (past.test(text) && request.test(text) && /做的|做过|开发|改|变|取消|更正|推翻|决定|约定|定的|定在|定了|敲定|确认|经历|进度|进展|过程|经过|回忆|梳理|总结|复盘|回顾|后来呢|再后来/u.test(text)) return true;
  return /\b(?:walk me through|trace|recap|look back (?:at|on)|history of|timeline of|how (?:has|did).{1,70}(?:evolve|change|progress|start)|what (?:changed|did we (?:originally|finally) (?:decide|agree)))\b/iu.test(text);
}

export function planMemoryThread(messages: BotMemoryMessage[], sourceId: string | undefined, blocked: Set<string>, limit?: TurnMemoryScope) {
  if (!sourceId || blocked.has(sourceId)) return;
  const index = messages.findIndex(message => message.id === sourceId);
  const source = messages[index];
  if (source?.role !== 'user' || source.senderId !== 'user') return;
  const query = visibleText(source.content);
  const scope = turnMemoryScope(query, limit);
  if (!query || scope?.mode === 'off' || !scope && !asksForMemoryThread(query)) return;
  const leads: string[] = [];
  if (followUp.test(query)) {
    const previous = messages.slice(0, index).reverse().find(m => m.role === 'user' && m.senderId === 'user'
      && !blocked.has(m.id) && !followUp.test(visibleText(m.content)));
    const topic = previous && visibleText(previous.content);
    if (!topic || topic.length > 160 || /~~~|```/u.test(topic)) return;
    leads.push(topic);
  }
  // Unnamed projects are often recorded under activities instead of the
  // generic noun. This is a search rewrite only, never evidence for a claim.
  const topic = leads[0] ?? query;
  if (!topic.includes('《') && /做的|做过|制作|开发|研发|编写/u.test(topic)) {
    if (/游戏/u.test(topic)) leads.push('自己开发的游戏项目，玩法和角色设计、制作、实机测试和试玩');
    else if (/软件|应用|程序|项目/u.test(topic)) leads.push('自己开发的项目，需求设计、实现、调试和版本测试');
  }
  if (scope) return { query: query.slice(0, 4000), leads, fromDate: scope.fromDate, toDate: scope.toDate };
  return { query, leads };
}
