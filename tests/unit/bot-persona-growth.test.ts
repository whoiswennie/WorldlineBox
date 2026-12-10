import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { BotStore } from '../../src/main/companion-bot/store';
import { growthHabits, personaTraitLimit, type GrowthInput } from '../../src/shared/companion-growth';

it('carries a tested judgment across real database restarts, preserves seed copies, and retracts derived changes', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wlb-growth-'));
  const db = path.join(dir, 'bot.sqlite');
  let store = new BotStore(db);
  try {
    store.createCompanion({ id: 'fish', name: '鱼', persona: '初始种子' });
    store.createCompanion({ id: 'fox', name: '狐', persona: '另一个伙伴' });
    const room = store.openDirect('fish');
    const branch = store.growth.ensure('fish');
    const base: GrowthInput = {
      act: 'form',
      direction: 'methodology',
      baseline: '我最看重干净整齐的轮廓。',
      thought: '我先观察动作是否传达清楚，再评价线条是否工整。',
      reason: '犹豫的笔触也能表达动作。',
      next: '下次看重心的变化。',
      quote: '线条会动',
      habit: 'compare',
    };
    const proof = (i: number) => ({
      room: room.id,
      domain: room.securityDomainId,
      source: 'msg' + i,
      origin: 'event' + i,
      ids: ['msg' + i],
      body: '这一张的线条会动。',
    });
    for (const thought of ['我最喜欢这首歌。','用户叫小林。','我昨天听了一首歌。'])
      expect(() => store.growth.commit('fish', branch.id, { ...base, direction: 'values', thought }, proof(1))).toThrow('VCP');
    expect(() => store.growth.commit('fish', branch.id, { ...base, direction: 'interest' }, proof(1))).toThrow();
    const first = store.growth.commit('fish', branch.id, base, proof(1));
    const confirm: GrowthInput = { ...base, act: 'confirm', parent: first.id };
    expect(() => store.growth.commit('fish', branch.id, confirm, { ...proof(2), ids: ['msg1'] })).toThrow('独立来源');
    const second = store.growth.commit('fish', branch.id, confirm, proof(2));
    expect(store.growth.commit('fish', branch.id, confirm, proof(2)).id).toBe(second.id);
    const third = store.growth.commit('fish', branch.id, { ...confirm, parent: second.id }, proof(3));
    expect(third.checks).toBe(2);
    expect(store.growth.commit('fish', branch.id, { ...confirm, parent: third.id }, proof(4)))
      .toMatchObject({id: third.id, alreadyEstablished: true});
    const story=store.growth.page('fish',branch.id,undefined,{chain:second.id});
    expect(story.records.map(r=>r.version)).toEqual([3,2,1]);
    expect(story.focused?.id).toBe(second.id);
    expect(() => store.growth.commit('fish', branch.id, { ...confirm, act: 'revise', parent: second.id }, proof(3))).toThrow(
      '已经认领',
    );
    expect(store.growth.render('fish', branch.id, 'other')).toContain(growthHabits.compare);
    expect(store.growth.render('fish', branch.id, 'other')).not.toContain(base.thought);
    store.growth.change('fish', branch.id, third.id, 'share');
    expect(store.growth.render('fish', branch.id, 'other')).toContain(base.thought);
    const queued = store.enqueue({ conversationId: room.id, senderId: 'user', content: '切换前的这一轮' }).events[0]!;
    const other = store.savePersonaTemplate('fish', { name: '另一种起点', prompt: '独立种子', activate: true });
    expect(store.growth.bind('fish', queued.id)).toBe(branch.id);
    expect(store.growth.page('fish').records).toEqual([]);
    store.close();
    store = new BotStore(db);
    store.activatePersonaTemplate('fish', 'default');
    expect(store.growth.page('fish')).toMatchObject({
      seed: '初始种子',
      records: [{ version: 3, checks: 2 }, { version: 2 }, { version: 1 }],
    });
    expect(store.growth.page('fish').current).toContain(base.thought);
    expect(() => store.growth.page('fox', branch.id)).toThrow();
    expect(store.getPersonaTemplate('fish', 'default').prompt).toBe('初始种子');
    store.growth.change('fish', branch.id, third.id, 'undo');
    expect(store.growth.page('fish').records[0]).toMatchObject({ undone: true, thought: base.thought });
    store.withdrawSources('fish', room.securityDomainId, ['msg1']);
    expect(store.growth.page('fish').records.every((r) => r.withdrawn && !r.thought && !r.quote)).toBe(true);
    expect(store.growth.page('fish').records[0]!.changes.map((c) => c.action)).toEqual(['share', 'undo', 'forget']);
    expect(store.growth.page('fish').current).toBe('初始种子');
    store.savePersonaTemplate('fish', { id: other.id, name: '另一起点', prompt: '新版种子', activate: true });
    expect(store.growth.page('fish').paths.length).toBe(3);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('keyset-pages an entire history without borrowing another character’s records', () => {
  const store = new BotStore(':memory:');
  try {
    store.createCompanion({ id: 'c', name: 'C', persona: 'seed' });
    const branch = store.growth.ensure('c');
    let parent: number | undefined;
    for (let i = 0; i < 37; i++)
      parent = store.growth.commit(
        'c',
        branch.id,
        { act: parent ? 'revise' : 'form', parent, baseline: '起初不愿尝试', direction: 'aspiration', thought: '愿望' + i, reason: '发现', next: '练习', quote: '试试' },
        { room: 'direct', domain: 'c', source: String(i), origin: String(i), ids: [String(i)], body: '试试' },
      ).id;
    const first = store.growth.page('c'),
      second = store.growth.page('c', branch.id, first.before);
    expect([...first.records, ...second.records].map((r) => r.version)).toEqual(Array.from({ length: 37 }, (_, i) => 37 - i));
    expect(second.before).toBeUndefined();
    expect(store.growth.page('c',branch.id,undefined,{query:'愿望0'})).toMatchObject({total:37,matches:1,records:[{thought:'愿望0'}]});
    expect(store.growth.page('c',branch.id,undefined,{view:'turning'}).matches).toBe(36);
    expect(store.growth.page('c',branch.id,undefined,{direction:'voice'}).matches).toBe(0);
    expect(store.growth.page('c',branch.id,undefined,{view:'current'})).toMatchObject({matches:1,records:[{thought:'愿望36'}]});
    expect(store.growth.render('c',branch.id,'c')).not.toContain('愿望0');
    expect(store.growth.render('c',branch.id,'another')).toBe('seed');
  } finally {
    store.close();
  }
});

it('requires a behavioral transition, trades traits across dimensions and caps the whole copy across audiences', () => {
  const store = new BotStore(':memory:');
  try {
    store.createCompanion({id:'fish',name:'鱼',persona:'嘴快'});
    const pathId = store.growth.ensure('fish').id;
    const base: GrowthInput = {act:'form',direction:'attitude',baseline:'习惯马上附和。',thought:'我愿意表达分歧。',
      next:'先说自己的选择。',reason:'附和让对方误解了我的意思。',quote:'你自己怎么想？'};
    let turn = 0;
    function commit(input: Partial<GrowthInput>, domain = 'direct') {
      const source = 'msg' + ++turn;
      return store.growth.commit('fish',pathId,{...base,...input},{room:domain,domain,source,ids:[source],origin:source,body:base.quote});
    }
    expect(() => commit({baseline:undefined,thought:'昨天听了一首歌。'})).toThrow('baseline');
    const original = commit({}).id;
    expect(() => commit({})).toThrow('已在生效');
    for (let i=1;i<personaTraitLimit;i++) commit({thought:'私下的倾向'+i},'other');
    expect(() => commit({thought:'想加的另一项特质'})).toThrow('已满');
    expect(() => commit({act:'revise',parent:original,direction:'emotion',thought:'我愿意先冷静下来。'},'other')).toThrow('其他成长方向或受众');
    const replacement = commit({act:'revise',parent:original,direction:'emotion',thought:'被质疑时我愿意放慢回应。',next:'听完后再问具体哪里有分歧。'}).id;
    const render = () => store.growth.render('fish',pathId,'direct');
    expect(render()).toContain('情绪反应');
    for (const old of [base.thought,base.reason,base.baseline!,base.quote,'私下的倾向']) expect(render()).not.toContain(old);
    const activeCount = () => store.growth.page('fish',pathId,undefined,{view:'current'}).matches;
    expect(activeCount()).toBe(personaTraitLimit);
    const released = commit({act:'release',direction:'emotion',parent:replacement}).id;
    expect(activeCount()).toBe(personaTraitLimit-1);
    const fresh = commit({direction:'identity',thought:'我更愿意做个倾听者。'}).id;
    expect(activeCount()).toBe(personaTraitLimit);
    store.growth.change('fish',pathId,released,'undo');
    expect(render()).toContain('倾听者');
    expect(render()).not.toContain('放慢回应');
    store.growth.change('fish',pathId,fresh,'undo');
    expect(render()).toContain('放慢回应');
    expect(activeCount()).toBe(personaTraitLimit);
  } finally { store.close(); }
});

it('upgrades a v24 profile without turning past observations into traits or rewriting its templates', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wlb-growth-upgrade-'));
  const db = path.join(dir,'bot.sqlite');
  let store = new BotStore(db);
  try {
    store.createCompanion({id:'fish',name:'鱼',persona:'起点'});
    store.savePersonaTemplate('fish',{name:'定制',prompt:'自定义设定',activate:true});
    const branch = store.growth.ensure('fish').id;
    store.taskTransaction(sql => {
      sql.prepare('DROP INDEX bot_growth_current').run();
      sql.prepare('ALTER TABLE bot_growth_records DROP COLUMN slot').run();
      sql.prepare('ALTER TABLE bot_growth_records DROP COLUMN baseline').run();
      sql.prepare(`INSERT INTO bot_growth_records(path,companion_id,domain,room,origin,version,source,evidence,act,direction,thought,
        reason,next,quote,checks,time) VALUES(?,'fish','d','d','m',1,'m','["m"]','form','interest','昨天听的歌','旧依据','再听一次','歌名',0,'2026-12-01')`).run(branch);
      sql.prepare('PRAGMA user_version=24').run();
    });
    store.close();
    store = new BotStore(db);
    expect(store.growth.ensure('fish').id).toBe(branch);
    expect(store.growth.render('fish',branch,'d')).toBe('自定义设定');
    expect(store.growth.page('fish')).toMatchObject({total:1,directions:[],records:[{legacy:true,active:false,thought:'昨天听的歌'}]});
  } finally { store.close(); rmSync(dir,{recursive:true,force:true}); }
});
