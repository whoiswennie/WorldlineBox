import { randomUUID } from 'node:crypto';
import {
  growthDirectionNames,
  growthHabits,
  growthInput,
  personaTraitLimit,
  type GrowthFilter,
  type GrowthInput,
  type GrowthPage,
  type GrowthPath,
  type GrowthRecord,
} from '../../shared/companion-growth';
import type { BotStore, BotTaskSql } from './store';
import type { BotEvent } from './types';

export const growthSchema = `
  CREATE TABLE IF NOT EXISTS bot_growth_paths(id TEXT PRIMARY KEY, companion_id TEXT NOT NULL REFERENCES bot_companions(id) ON DELETE CASCADE,
    template_id TEXT NOT NULL,name TEXT NOT NULL,seed TEXT NOT NULL,created TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS bot_growth_owner ON bot_growth_paths(companion_id,template_id);
  CREATE TABLE IF NOT EXISTS bot_growth_records(id INTEGER PRIMARY KEY AUTOINCREMENT,path TEXT NOT NULL REFERENCES bot_growth_paths(id) ON DELETE CASCADE, companion_id TEXT NOT NULL,
    domain TEXT NOT NULL,room TEXT NOT NULL,origin TEXT NOT NULL,version INTEGER NOT NULL,source TEXT NOT NULL,evidence TEXT NOT NULL,
    act TEXT NOT NULL,direction TEXT NOT NULL,thought TEXT NOT NULL,reason TEXT NOT NULL,next TEXT NOT NULL,quote TEXT NOT NULL,habit TEXT,
    parent INTEGER,checks INTEGER NOT NULL,time TEXT NOT NULL,shared INTEGER NOT NULL DEFAULT 0,withdrawn INTEGER NOT NULL DEFAULT 0,
    baseline TEXT,slot INTEGER CHECK(slot BETWEEN 1 AND ${personaTraitLimit}),
    UNIQUE(path,origin),UNIQUE(path,version));
  CREATE INDEX IF NOT EXISTS bot_growth_parent ON bot_growth_records(parent);
  CREATE INDEX IF NOT EXISTS bot_growth_history ON bot_growth_records(path,id);
  CREATE INDEX IF NOT EXISTS bot_growth_domain ON bot_growth_records(domain,path);
  CREATE TABLE IF NOT EXISTS bot_growth_changes(id INTEGER PRIMARY KEY,record_id INTEGER NOT NULL REFERENCES bot_growth_records(id) ON DELETE CASCADE,
    companion_id TEXT NOT NULL,action TEXT NOT NULL,time TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS bot_growth_changes_record ON bot_growth_changes(record_id,id);
  CREATE TRIGGER IF NOT EXISTS bot_growth_change_log AFTER UPDATE OF withdrawn,shared ON bot_growth_records
    WHEN NEW.withdrawn!=OLD.withdrawn OR NEW.shared!=OLD.shared BEGIN
    INSERT INTO bot_growth_changes(record_id,companion_id,action,time) VALUES(NEW.id,NEW.companion_id,
      CASE WHEN NEW.withdrawn=1 THEN 'forget' WHEN NEW.withdrawn=2 THEN 'undo' WHEN NEW.shared=1 THEN 'share' ELSE 'unshare' END,
      strftime('%Y-%m-%dT%H:%M:%fZ','now'));
    END;`;

const live = `r.slot IS NOT NULL AND r.direction!='interest' AND r.withdrawn=0 AND NOT EXISTS(SELECT 1 FROM bot_growth_records n
  WHERE n.path=r.path AND n.slot=r.slot AND n.id>r.id AND n.withdrawn=0)`;
const slots = Array.from({ length: personaTraitLimit }, (_, i) => i + 1);
const pathCols = 'id,template_id AS templateId,name,created';
interface PathRow extends GrowthPath {
  seed: string;
}
interface Row extends Omit<GrowthRecord, 'evidence' | 'withdrawn' | 'shared' | 'active' | 'changes' | 'legacy'> {
  slot: number | null;
  evidence: string;
  changes: string;
  domain: string;
  withdrawn: number;
  shared: number;
  active: number;
}
export interface GrowthEvidence {
  origin: string;
  source: string;
  domain: string;
  room: string;
  ids: string[];
  body: string;
}

export class GrowthEvidenceError extends Error {}

// Common object preferences and episodic facts can be labelled as a value or
// principle by the model. Validate the claim itself, independently of its label.
function objectMemory(claim: string) {
  const preference = /^(?:我|自己)(?:现在|开始|变得|最|更|很|一直|发现自己|觉得自己)*(?:喜欢|爱听|爱吃|爱看|偏爱|讨厌|钟爱|迷上)(?!先|用|在.{0,12}时|把|让|听完再|说清|通过)|(?:最喜欢的|最爱的)(?:歌|书|食物|游戏|颜色)|^my (?:favou?rite|preferred)\b|^i (?:really |now |especially )?(?:like|love|prefer|enjoy) (?!to (?:ask|compare|check)|asking|comparing|checking)/iu;
  const fact = /^(?:用户|对方)(?:叫|喜欢|住在|出生|告诉我)|^我(?:昨天|今天|刚刚|记得|听过|看过|吃过)|^(?:the user (?:is named|likes|lives)|i (?:remember that|listened to|watched|ate)\b)/iu;
  return preference.test(claim.trim()) || fact.test(claim.trim());
}

// One indexed lookup per slot. A release remains the head until the slot is reused.
type CurrentTrait = Pick<Row, 'id' | 'domain' | 'shared' | 'thought' | 'next' | 'checks' | 'habit'> & {slot: number; direction: GrowthInput['direction']};
function currentTraits(sql: BotTaskSql, path: string) {
  return sql.prepare(`WITH slots(slot) AS (VALUES ${slots.map(n => '(' + n + ')').join(',')})
    SELECT r.id,r.slot,r.direction,r.domain,r.shared,r.thought,r.next,r.checks,r.habit FROM bot_growth_records r
    WHERE r.id IN (SELECT (SELECT n.id FROM bot_growth_records n WHERE n.path=? AND n.slot=slots.slot
      AND n.withdrawn=0 ORDER BY n.id DESC LIMIT 1) FROM slots)
    AND r.act!='release' AND r.direction!='interest' ORDER BY r.id DESC`).all(path) as CurrentTrait[];
}

export const traitGuide =
  '人格成长只在你的惯常判断或行为发生持久改变时发生。世界观是如何理解人和事；价值观是遇到冲突时优先考虑什么；方法论是面对一类问题如何判断和行动。性格、自我定位、待人态度、调节情绪和说话的习惯也可以成长。' +
  '写清原来通常怎样、现在哪一点不同、遇到类似情境会如何表达或行动。依自己的性格取舍：可能变得亲近，也可能更有距离；可能更坦率，也可能更含蓄。' +
  '去掉人名、作品名和本次事件后，这个变化还能指导另一场不同的对话吗？如果只能说出记住了什么、喜欢什么、听过什么或此刻心情，按需交给 VCP。例如，喜欢一首歌归记忆；从一遇到分歧就附和，变为先说明自己的判断依据，再听对方意见，属于待人态度和方法的变化。' +
  '有同类倾向先修订。保留真正重要的倾向；位置用满时，只有确实愿意改变旧倾向才用 revise 指明它，也可以主动 release。' +
  '改变的倾向自然体现在回应里，除非被问起，无需向用户报告成长编号或流程。';

export const growthGuide =
  traitGuide + ' 用户直接给你相处方式、语气或态度的反馈，也可以成为改变的依据。若你采纳为今后的惯常做法，在答复前调用 persona_grow；原设定已有类似性格时，可以调整表现的频率、程度或场合。有同类生效特质用 revise。只在这一句临时表演、已经完全符合或决定保留原状，就按实际意图回应。单纯的风格反馈无需写日记。quote 逐字引用本轮来信、实际分享的作品（cardId）或本域已索引的 VCP 日记（noteId）。独立经历真正检验了探索中的倾向，才用 confirm。';

// Match only a standalone request addressed to this companion. Mixed messages
// can contain independent facts for VCP and use the normal tool selection.
export function isStandaloneVoiceFeedback(event: Pick<BotEvent, 'senderType' | 'content'>) {
  if (event.senderType !== 'user') return false;
  const text = event.content.trim().replace(/[。.!！?？]+$/u, '').trim();
  if (text.length > 200 || /[。.!！?？;；\n：“”「」]|记住|记下|记录|日记|remember|diary/iu.test(text)) return false;
  const manner = /^(?:(?:我希望|我想让|希望|麻烦|请)?你(?:以后|今后|平时)?(?:可以|能不能|能|尽量)?|(?:以后|今后|平时|请)(?:你)?)(?:使用|采用|用|换成).{1,80}(?:口气|语气|口吻|风格|方式)(?:来)?(?:跟我|和我|对我)(?:说话|聊天|交流)[吧呀啊呢]*$/u;
  const tone = /^(?:(?:我希望|希望|请)?你|以后|今后)(?:以后|平时)?(?:跟我|和我)?(?:说话|聊天|回复)(?:时|的时候)?(?:的?语气|的?口吻)?(?:可以|能不能|尽量)?(?:再|更)?[\p{Script=Han}]{1,10}(?:一些|一点)[吧呀啊呢]*$/u;
  const english = /^(?:please |could you |can you |i(?: would like| want) you to |from now on,? )?(?:talk|speak|chat) (?:to|with) me (?:in (?:a |an )?[\w -]{1,55}(?:tone|style|voice)|more [\w-]+)(?: from now on)?$/iu;
  return manner.test(text) || tone.test(text) || english.test(text);
}

export const voiceFeedbackGuide = '这是用户直接对你说话方式的反馈。若接受为日常表达，在回复前用 persona_grow 的 voice 方向记录具体调整，引用这次原话；一次性配合或维持现状可直接回复。';

export class PersonaGrowth {
  constructor(private readonly store: BotStore) {}

  onChange?: (companionId: string) => void;

  notify(companionId: string) {
    if (this.onChange) queueMicrotask(() => this.onChange?.(companionId));
  }

  // A template edit starts a new lineage. Re-selecting a template resumes its latest lineage.
  ensure(companionId: string, templateId?: string): PathRow {
    return this.store.taskTransaction((sql) => {
      const template = sql
        .prepare(
          `SELECT t.id,t.name,t.prompt FROM bot_persona_templates t JOIN bot_persona_settings s
        ON t.companion_id=s.companion_id WHERE t.companion_id=? AND t.id=COALESCE(?,s.active_id) AND t.deleted=0`,
        )
        .get(companionId, templateId ?? null) as { id: string; name: string; prompt: string } | undefined;
      if (!template) throw Error('人格模板不存在。');
      const prev = sql
        .prepare(
          `SELECT ${pathCols},seed FROM bot_growth_paths WHERE companion_id=? AND template_id=? ORDER BY rowid DESC LIMIT 1`,
        )
        .get(companionId, template.id) as PathRow | undefined;
      if (prev?.seed === template.prompt) return prev;
      const row = {
        id: randomUUID(),
        templateId: template.id,
        name: template.name,
        seed: template.prompt,
        created: new Date().toISOString(),
      };
      sql
        .prepare('INSERT INTO bot_growth_paths VALUES(?,?,?,?,?,?)')
        .run(row.id, companionId, row.templateId, row.name, row.seed, row.created);
      this.notify(companionId);
      return row;
    });
  }

  bind(companionId: string, event: string) {
    const key = 'growth-path:' + event;
    return this.store.taskTransaction(() => {
      const bound = this.store.getMetadata(key);
      if (bound) return bound;
      const path = this.ensure(companionId).id;
      this.store.setMetadata(key, path);
      return path;
    });
  }

  render(companionId: string, path: string, domain?: string) {
    return this.store.taskTransaction((sql) => {
      const row = sql.prepare('SELECT seed FROM bot_growth_paths WHERE id=? AND companion_id=?').get(path, companionId) as
        { seed: string } | undefined;
      if (!row) throw Error('人格副本不存在。');
      const active = currentTraits(sql, path);
      const records = active.filter(r => r.domain === domain || r.shared);
      const habits = [...new Set(active.flatMap(r => r.checks >= 2 && r.habit ? [r.habit] : []))];
      const parts = [row.seed];
      if (habits.length) parts.push('已经养成的习惯\n' + habits.map(habit => growthHabits[habit]).join('\n'));
      if (records.length)
        parts.push(
          '当前人格（在对应情境中，按此处的倾向作答和行动）\n' +
            records
              .map((r) =>
                [
                  `【${growthDirectionNames[r.direction]} · ${r.checks >= 2 ? '已多次检验' : '探索中'}${r.domain === domain ? ' · #' + r.id : ''}】${r.thought}`,
                  ...(r.domain === domain ? ['通常的表现：' + r.next] : []),
                ].join('\n'),
              )
              .join('\n\n'),
        );
      return parts.join('\n\n');
    });
  }

  commit(companionId: string, path: string, raw: unknown, proof: GrowthEvidence) {
    const parsed = growthInput.safeParse(raw);
    if (!parsed.success) throw new GrowthEvidenceError(parsed.error.issues.map(i => i.message).join(' '));
    const input = parsed.data;
    if (input.act !== 'release' && objectMemory(input.thought))
      throw new GrowthEvidenceError('这项内容描述的是事实、经历或对象喜好。可按需存入 VCP；人格成长需要能迁移到其他情境的判断或行为改变。');
    if (!proof.body.includes(input.quote)) throw new GrowthEvidenceError('引用与本轮经历或指定日记原文不符。');
    const ids = [...new Set(proof.ids.filter(Boolean))];
    if (!ids.length || ids.length > 4000) throw new GrowthEvidenceError('成长依据超出可核对的范围。');
    return this.store.taskTransaction((sql) => {
      if (!sql.prepare('SELECT 1 FROM bot_growth_paths WHERE id=? AND companion_id=?').get(path, companionId))
        throw new GrowthEvidenceError('成长副本与伙伴不符。');
      const existing = sql.prepare('SELECT * FROM bot_growth_records WHERE path=? AND origin=?').get(path, proof.origin) as
        Row | undefined;
      if (existing) {
        if (existing.withdrawn) throw new GrowthEvidenceError('该成长记录已撤回。');
        if (
          existing.thought !== input.thought ||
          existing.act !== input.act ||
          (input.act === 'form' && existing.baseline !== input.baseline) ||
          existing.direction !== input.direction ||
          existing.parent !== (input.parent ?? null) ||
          existing.quote !== input.quote ||
          existing.source !== proof.source ||
          existing.reason !== input.reason ||
          existing.next !== input.next ||
          (input.act !== 'confirm' && existing.habit !== (input.habit ?? null))
        )
          throw new GrowthEvidenceError('这次经历已经认领过一个判断。');
        return { id: existing.id, alreadyRecorded: true };
      }
      for (let i = 0; i < ids.length; i += 200)
        if (this.store.withdrawnIn(companionId, proof.domain, ids.slice(i, i + 200)).size)
          throw new GrowthEvidenceError('该成长依据已经撤回。');
      let checks = 0;
      const active = currentTraits(sql, path);
      let slot: number;
      let habit = input.habit;
      const duplicate = active.some(r => r.domain === proof.domain && r.id !== input.parent && r.thought === input.thought);
      if ((input.act === 'form' || input.act === 'revise') && duplicate)
        throw new GrowthEvidenceError('同一特质已在生效，可沿原编号修订。');
      if (input.parent) {
        const prior = active.find(r => r.id === input.parent && r.domain === proof.domain);
        if (!prior || (input.act !== 'revise' && prior.direction !== input.direction))
          throw new GrowthEvidenceError('原特质已变化，或属于其他成长方向或受众。');
        slot = prior.slot;
        if (input.act === 'revise' && prior.thought === input.thought && prior.next === input.next)
          throw new GrowthEvidenceError('修订需要说明倾向或行为发生了什么变化。');
        if (input.act === 'confirm') {
          if (prior.thought !== input.thought || prior.next !== input.next)
            throw new GrowthEvidenceError('确认须沿用当前特质及其表现，改变请用 revise。');
          if (prior.checks >= 2) return { id: prior.id, checks: prior.checks, alreadyEstablished: true };
          habit = prior.habit ?? undefined;
          const reused = sql
            .prepare(
              `WITH RECURSIVE chain(id,parent,evidence) AS (
            SELECT id,parent,evidence FROM bot_growth_records WHERE id=? UNION ALL SELECT r.id,r.parent,r.evidence FROM bot_growth_records r JOIN chain c ON r.id=c.parent)
            SELECT 1 FROM chain,json_each(chain.evidence) e WHERE e.value IN (SELECT value FROM json_each(?)) LIMIT 1`,
            )
            .get(input.parent, JSON.stringify(ids));
          if (reused) throw new GrowthEvidenceError('检验需要另一件有独立来源的经历。');
          checks = prior.checks + 1;
        }
      } else {
        const free = slots.find(n => !active.some(r => r.slot === n));
        if (!free) throw new GrowthEvidenceError('当前人格已满。可以保留原状，或在确有取舍时用 revise 指明本会话中被替代的特质。');
        slot = free;
      }
      const result = sql
        .prepare(
          `INSERT INTO bot_growth_records(path,slot,baseline,domain,room,origin,source,evidence,act,direction,thought,reason,next,quote,habit,parent,checks,time,companion_id,version)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,(SELECT COALESCE(MAX(version),0)+1 FROM bot_growth_records WHERE path=?))`,
        )
        .run(
          path,
          slot,
          input.act === 'form' ? input.baseline : null,
          proof.domain,
          proof.room,
          proof.origin,
          proof.source,
          JSON.stringify(ids),
          input.act,
          input.direction,
          input.thought,
          input.reason,
          input.next,
          input.quote,
          habit ?? null,
          input.parent ?? null,
          checks,
          new Date().toISOString(),
          companionId,
          path,
        );
      if (input.act === 'confirm')
        sql
          .prepare('UPDATE bot_growth_records SET shared=(SELECT shared FROM bot_growth_records WHERE id=?) WHERE id=?')
          .run(input.parent, result.lastInsertRowid);
      this.notify(companionId);
      return { id: Number(result.lastInsertRowid), checks };
    });
  }

  page(companionId: string, path?: string, before?: number, filter: GrowthFilter = {}): GrowthPage {
    const current = this.ensure(companionId);
    return this.store.taskTransaction((sql) => {
      const paths = sql
        .prepare(`SELECT ${pathCols} FROM bot_growth_paths WHERE companion_id=? ORDER BY rowid DESC`)
        .all(companionId) as GrowthPath[];
      const selected = path ? paths.find((p) => p.id === path) : current;
      if (!selected) throw Error('成长副本不存在。');
      const seed = (sql.prepare('SELECT seed FROM bot_growth_paths WHERE id=?').get(selected.id) as PathRow).seed;
      const counts = sql
        .prepare('SELECT direction,COUNT(*) AS count FROM bot_growth_records WHERE path=? GROUP BY direction')
        .all(selected.id) as GrowthPage['counts'];
      const total = counts.reduce((n, item) => n + item.count, 0);
      const predicates = ['r.path=?'];
      const values: Array<string | number> = [selected.id];
      let tree = '';
      if (filter.chain) {
        tree = `WITH RECURSIVE ancestors(id,parent) AS (
          SELECT id,parent FROM bot_growth_records WHERE path=? AND id=? UNION ALL
          SELECT r.id,r.parent FROM bot_growth_records r JOIN ancestors a ON r.id=a.parent),
          family(id) AS (SELECT id FROM ancestors WHERE parent IS NULL UNION ALL
          SELECT r.id FROM bot_growth_records r JOIN family f ON r.parent=f.id) `;
        values.unshift(selected.id, filter.chain);
        predicates.push('r.id IN (SELECT id FROM family)');
      }
      if (filter.direction) {
        predicates.push('r.direction=?');
        values.push(filter.direction);
      }
      if (filter.view === 'open') predicates.push(live + " AND r.act!='release' AND r.checks<2");
      if (filter.view === 'current') predicates.push(live + " AND r.act!='release'");
      if (filter.view === 'turning') predicates.push("r.act IN ('revise','release') AND r.withdrawn=0");
      if (filter.query) {
        predicates.push(
          "r.withdrawn!=1 AND instr(lower(r.thought||char(10)||r.reason||char(10)||r.next||char(10)||r.quote||char(10)||COALESCE(r.baseline,'')||char(10)||COALESCE(c.title,'')),lower(?))>0",
        );
        values.push(filter.query);
      }
      const from = ' FROM bot_growth_records r LEFT JOIN bot_conversations c ON c.id=r.room WHERE ' + predicates.join(' AND ');
      const columns = `SELECT r.*,c.title AS roomTitle,(SELECT thought FROM bot_growth_records WHERE id=r.parent) AS previous,
        (SELECT json_group_array(json_object('action',action,'time',time)) FROM
        (SELECT action,time FROM bot_growth_changes WHERE record_id=r.id ORDER BY id)) AS changes, (${live} AND r.act!='release') AS active`;
      const matches =
        predicates.length === 1 ? total : (sql.prepare(tree + 'SELECT COUNT(*) AS n' + from).get(...values) as { n: number }).n;
      const rows = sql
        .prepare(tree + columns + from + ' AND r.id<? ORDER BY r.id DESC LIMIT 31')
        .all(...values, before ?? Number.MAX_SAFE_INTEGER) as Row[];
      const record = (r: Row): GrowthRecord => ({
        id: r.id, version: r.version, parent: r.parent, previous: r.previous, roomTitle: r.roomTitle,
        act: r.act, direction: r.direction, baseline: r.baseline, thought: r.thought, reason: r.reason,
        next: r.next, quote: r.quote, habit: r.habit, time: r.time, checks: r.checks,
        source: r.source, origin: r.origin, room: r.room, legacy: r.slot === null,
        evidence: JSON.parse(r.evidence),
        changes: JSON.parse(r.changes),
        active: !!r.active,
        shared: !!r.shared,
        withdrawn: r.withdrawn === 1,
        undone: r.withdrawn === 2,
      });
      const records = rows.slice(0, 30).map(record);
      const target =
        filter.chain &&
        (rows.find((r) => r.id === filter.chain) ??
          (sql
            .prepare(
              columns + ' FROM bot_growth_records r LEFT JOIN bot_conversations c ON c.id=r.room WHERE r.path=? AND r.id=?',
            )
            .get(selected.id, filter.chain) as Row | undefined));
      const direct = sql.prepare('SELECT domain_id AS domain FROM bot_conversations WHERE direct_key=?').get(companionId) as
        { domain: string } | undefined;
      const directions = currentTraits(sql, selected.id).map(({id,checks,direction,thought,next}) => ({id,checks,direction,thought,next}));
      return {
        total,
        matches,
        counts,
        focused: target ? record(target) : undefined,
        activePath: current.id,
        paths,
        directions,
        path: paths.find((p) => p.id === selected.id),
        seed,
        current: this.render(companionId, selected.id, direct?.domain),
        records,
        ...(rows.length > 30 && { before: records.at(-1)!.id }),
      };
    });
  }

  source(companionId: string, path: string, record: number) {
    const row = this.store.taskTransaction((sql) =>
      sql
        .prepare(
          'SELECT room,domain,source,origin FROM bot_growth_records WHERE companion_id=? AND path=? AND id=? AND withdrawn!=1',
        )
        .get(companionId, path, record),
    ) as Pick<Row, 'room' | 'domain' | 'source' | 'origin'> | undefined;
    if (!row) throw Error('成长依据已撤回或不可用。');
    const room = this.store.getConversation(row.room);
    if (
      !room ||
      room.dissolvedAt ||
      room.securityDomainId !== row.domain ||
      !room.memberIds.includes(companionId) ||
      (!room.memberIds.includes('user') && room.userRole !== 'observer')
    )
      throw Error('当前无法查阅这一经历的原文。');
    return { ...row, audience: room };
  }

  change(companionId: string, path: string, id: number, action: 'share' | 'unshare' | 'undo') {
    this.store.taskTransaction((sql) => {
      const row = sql
        .prepare(
          `SELECT r.id FROM bot_growth_records r JOIN bot_growth_paths p ON p.id=r.path WHERE p.companion_id=?
        AND r.path=? AND r.id=? AND r.withdrawn=0`,
        )
        .get(companionId, path, id);
      if (!row) throw Error('此成长记录不可用。');
      this.notify(companionId);
      if (action === 'undo') this.redact(sql, [id], true);
      else sql.prepare('UPDATE bot_growth_records SET shared=? WHERE id=?').run(Number(action === 'share'), id);
    });
  }

  withdraw(sql: BotTaskSql, companionId: string, domain: string, ids: string[]) {
    const rows = sql
      .prepare(
        `SELECT r.id FROM bot_growth_records r JOIN bot_growth_paths p ON p.id=r.path
      WHERE p.companion_id=? AND r.domain=? AND r.withdrawn!=1 AND EXISTS(SELECT 1 FROM json_each(r.evidence) e
      WHERE e.value IN (SELECT value FROM json_each(?)))`,
      )
      .all(companionId, domain, JSON.stringify(ids)) as { id: number }[];
    if (rows.length) this.notify(companionId);
    if (rows.length)
      this.redact(
        sql,
        rows.map((r) => r.id),
      );
  }

  private redact(sql: BotTaskSql, ids: number[], undo = false) {
    sql
      .prepare(
        `WITH RECURSIVE affected(id) AS (SELECT value FROM json_each(?) UNION SELECT r.id FROM bot_growth_records r
      JOIN affected a ON r.parent=a.id) UPDATE bot_growth_records SET shared=0,
      ${undo ? 'withdrawn=CASE WHEN withdrawn=1 THEN 1 ELSE 2 END' : "withdrawn=1,thought='',baseline=NULL,reason='',next='',quote='',habit=NULL,evidence='[]'"}
      WHERE id IN (SELECT id FROM affected)`,
      )
      .run(JSON.stringify(ids));
  }
}
