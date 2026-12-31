import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BotStore } from '../../src/main/companion-bot/store';
import { BotService } from '../../src/main/companion-bot/service';
import { BOT_PERSONA_TEMPLATE_LIMIT, botRequestSchema } from '../../src/shared/companion-bot';
import { BUILTIN_BOT_COMPANIONS, DEFAULT_BOT_COMPANION_ID, builtinBotCompanion } from '../../src/shared/builtin-bot-companions';
import { builtinBotPersonaTemplates } from '../../src/shared/builtin-bot-personas';

let root: string, store: BotStore;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'wlb-persona-templates-'));
  store = new BotStore(path.join(root, 'bot.sqlite'));
  store.createCompanion({ id: DEFAULT_BOT_COMPANION_ID, name: '大肥鱼', persona: builtinBotCompanion(DEFAULT_BOT_COMPANION_ID)!.persona });
  store.createCompanion({ id: 'custom', name: '自建伙伴', persona: '保留这份初始人格。' });
});
afterEach(() => {
  store.close();
  if (path.dirname(path.resolve(root)) !== path.resolve(tmpdir()) || !path.basename(root).startsWith('wlb-persona-templates-')) throw Error('Invalid persona fixture cleanup');
  rmSync(root, { recursive: true, force: true });
});

it('lists bounded metadata and fetches the selected complete prompt without truncating documents', () => {
  const catalog = store.listPersonaTemplates(DEFAULT_BOT_COMPANION_ID);
  expect(catalog.activeId).toBe('default'); expect(catalog.items).toHaveLength(1);
  expect(catalog.items.map(item => item.id).sort()).toEqual(builtinBotPersonaTemplates(DEFAULT_BOT_COMPANION_ID).map(item => item.id).sort());
  expect(catalog.items.every(item => !('prompt' in item))).toBe(true);
  for (const builtin of builtinBotPersonaTemplates(DEFAULT_BOT_COMPANION_ID)) {
    expect(store.getPersonaTemplate(DEFAULT_BOT_COMPANION_ID, builtin.id)).toMatchObject({ name: builtin.name, prompt: builtin.prompt, builtin: true, modified: false });
  }
  expect(store.listPersonaTemplates('custom')).toMatchObject({ activeId: 'default', items: [{ id: 'default', builtin: false, isDefault: true }] });
});

it('replaces retired templates with the character seed once, preserving the new selection on restart', () => {
  const filename = store.filename, exact = '  这是迁移前保存的个人人格。\n不要改写其字节。  ';
  store.close();
  const PersonaDatabase = Database as new (filename: string) => { prepare(sql: string): { run(...args: unknown[]): unknown }; exec(sql: string): void; close(): void };
  const legacy = new PersonaDatabase(filename);
  legacy.prepare('UPDATE bot_companions SET persona=? WHERE id=?').run(exact, DEFAULT_BOT_COMPANION_ID);
  legacy.exec('DROP TABLE bot_persona_settings; DROP TABLE bot_persona_templates; PRAGMA user_version=17'); legacy.close();
  store = new BotStore(filename);
  expect(store.getCompanion(DEFAULT_BOT_COMPANION_ID)).toMatchObject({ persona: builtinBotCompanion(DEFAULT_BOT_COMPANION_ID)!.persona, activePersonaId: 'default' });
  expect(store.listPersonaTemplates(DEFAULT_BOT_COMPANION_ID).items).toHaveLength(1);
  expect(store.getPersonaTemplate(DEFAULT_BOT_COMPANION_ID, 'default').prompt).toBe(builtinBotCompanion(DEFAULT_BOT_COMPANION_ID)!.persona);
  store.close(); store = new BotStore(filename);
  expect(store.getCompanion(DEFAULT_BOT_COMPANION_ID)).toMatchObject({ persona: builtinBotCompanion(DEFAULT_BOT_COMPANION_ID)!.persona, activePersonaId: 'default' });
});

it('upgrades every exact untouched historical default and its active companion projection on restart', () => {
  for (const builtin of BUILTIN_BOT_COMPANIONS) {
    const historical = '历史默认设定·' + builtin.id;
    if (!store.getCompanion(builtin.id)) store.createCompanion({ id: builtin.id, name: builtin.name, persona: builtin.persona });
    store.taskTransaction(sql => {
      sql.prepare("UPDATE bot_persona_templates SET prompt=?,original_prompt=? WHERE companion_id=? AND id='default'").run(historical, historical, builtin.id);
      sql.prepare('UPDATE bot_companions SET persona=? WHERE id=?').run(historical, builtin.id);
      sql.prepare("UPDATE bot_growth_paths SET seed=? WHERE companion_id=? AND template_id='default'").run(historical, builtin.id);
    });
  }
  const filename = store.filename; store.close(); store = new BotStore(filename);
  for (const builtin of BUILTIN_BOT_COMPANIONS) {
    expect(store.getCompanion(builtin.id)).toMatchObject({ persona: builtin.persona, activePersonaId: 'default' });
    expect(store.getPersonaTemplate(builtin.id, 'default')).toMatchObject({ prompt: builtin.persona, modified: false });
    const { seed, current, paths } = store.growth.page(builtin.id);
    expect(paths).toHaveLength(1);
    expect(seed).toBe(builtin.persona);
    expect(current).toContain(builtin.persona);
  }
  store.close(); store = new BotStore(filename);
  expect(store.getCompanion('gpt')!.persona).toBe(builtinBotCompanion('gpt')!.persona);
});

it('keeps learned speech and relationships on the same path when an untouched built-in voice is refreshed', () => {
  const id = DEFAULT_BOT_COMPANION_ID, previous = '旧版鲸鱼的初始人格。';
  const { name, persona } = builtinBotCompanion('claude')!;
  store.createCompanion({ id: 'claude', name, persona });
  const path = store.growth.ensure(id).id, room = store.openDirect(id);
  const thought = '解释操作时，我习惯把最容易点错的地方提前说。';
  const change = store.growth.commit(id, path, {
    act: 'form', direction: 'voice', baseline: '我习惯照顺序讲完。', thought,
    reason: '提醒放在最后可能已经来不及。', next: '开头先说容易混淆的按钮。', quote: '先说容易点错的地方',
  }, { room: room.id, domain: room.securityDomainId, source: 'msg', origin: 'turn', ids: ['msg'], body: '先说容易点错的地方。' });
  const friends = store.relationships.page(id).current;
  expect(friends).toHaveLength(1);
  store.taskTransaction(sql => {
    sql.prepare("UPDATE bot_persona_templates SET prompt=?,original_prompt=? WHERE companion_id=? AND id='default'").run(previous, previous, id);
    sql.prepare('UPDATE bot_companions SET persona=? WHERE id=?').run(previous, id);
    sql.prepare('UPDATE bot_growth_paths SET seed=? WHERE id=?').run(previous, path);
  });
  const filename = store.filename; store.close(); store = new BotStore(filename);
  const page = store.growth.page(id);
  expect(page.activePath).toBe(path);
  expect(page.paths).toHaveLength(1);
  expect(page.seed).toBe(builtinBotCompanion(id)!.persona);
  expect(page.current).toContain(page.seed);
  expect(page.current).toContain(thought);
  expect(page.records).toMatchObject([{ id: change.id, active: true }]);
  expect(store.relationships.page(id).current).toEqual(friends);
});

it('keeps exact user-edited prompt bytes and nicknames while updating restore baselines', () => {
  const builtin = builtinBotCompanion('gpt')!, historical = '历史白龙设定', exact = '  我自己的白龙设定。\n保持这些空格与换行。  ';
  store.createCompanion({ id: builtin.id, name: '我起的昵称', persona: builtin.persona });
  store.taskTransaction(sql => {
    sql.prepare("UPDATE bot_persona_templates SET name=?,prompt=?,original_prompt=? WHERE companion_id=? AND id='default'").run('我的人格名字', exact, historical, builtin.id);
    sql.prepare('UPDATE bot_companions SET persona=? WHERE id=?').run(exact, builtin.id);
  });
  const filename = store.filename; store.close(); store = new BotStore(filename);
  expect(store.getCompanion('gpt')).toMatchObject({ name: '我起的昵称', persona: exact, activePersonaId: 'default' });
  expect(store.getPersonaTemplate('gpt', 'default')).toMatchObject({ name: '我的人格名字', prompt: exact, modified: true });
  expect(store.restorePersonaTemplates('gpt', 'default')).toMatchObject({ name: '默认人格', prompt: builtin.persona, modified: false });
});
it('updates an inactive default without replacing an active custom template or reviving a deleted template', () => {
  const id = DEFAULT_BOT_COMPANION_ID, deleted = store.savePersonaTemplate(id,{name:'旧草稿',prompt:'草稿'}), custom = store.savePersonaTemplate(id, { name: '我的日常', prompt: '保留我选中的自建模板。', activate: true });
  store.deletePersonaTemplate(id, deleted.id);
  store.taskTransaction(sql => sql.prepare("UPDATE bot_persona_templates SET name=?,prompt=?,original_prompt=? WHERE companion_id=? AND id='default'")
    .run('只改过模板名字', '历史默认设定', '历史默认设定', id));
  const filename = store.filename; store.close(); store = new BotStore(filename);
  expect(store.getCompanion(id)).toMatchObject({ activePersonaId: custom.id, persona: custom.prompt });
  expect(store.getPersonaTemplate(id, 'default')).toMatchObject({ name: '只改过模板名字', prompt: builtinBotCompanion(id)!.persona, modified: true });
  expect(store.listPersonaTemplates(id).items.some(item => item.id === deleted.id)).toBe(false);
});

it('refreshes only the latest matching default path even when a custom persona is active', () => {
  const id = DEFAULT_BOT_COMPANION_ID, old = '先前的内置人格', original = store.growth.ensure(id).id;
  store.savePersonaTemplate(id, { id: 'default', name: '默认人格', prompt: '手动编辑的版本' });
  const edited = store.growth.ensure(id).id;
  store.restorePersonaTemplates(id, 'default');
  const latest = store.growth.ensure(id).id;
  const custom = store.savePersonaTemplate(id, { name: '自建', prompt: '保留这份人格。', activate: true });
  store.taskTransaction(sql => {
    sql.prepare("UPDATE bot_persona_templates SET prompt=?,original_prompt=? WHERE companion_id=? AND id='default'").run(old, old, id);
    sql.prepare('UPDATE bot_growth_paths SET seed=? WHERE id IN (?,?)').run(old, original, latest);
  });
  const filename = store.filename; store.close(); store = new BotStore(filename);
  expect(store.growth.ensure(id).seed).toBe(custom.prompt);
  expect(store.growth.page(id, original).seed).toBe(old);
  expect(store.growth.page(id, edited).seed).toBe('手动编辑的版本');
  store.activatePersonaTemplate(id, 'default');
  expect(store.growth.ensure(id)).toMatchObject({ id: latest, seed: builtinBotCompanion(id)!.persona });
});

it('recognizes exact pre-template built-in defaults instead of migrating them as user custom personas', () => {
  const filename = store.filename, historical = '旧鲸鱼设定';
  store.close();
  const PersonaDatabase = Database as new (filename: string) => { prepare(sql: string): { run(...args: unknown[]): unknown }; exec(sql: string): void; close(): void };
  const legacy = new PersonaDatabase(filename);
  legacy.prepare('UPDATE bot_companions SET persona=? WHERE id=?').run(historical, DEFAULT_BOT_COMPANION_ID);
  legacy.exec('DROP TABLE bot_persona_settings; DROP TABLE bot_persona_templates; PRAGMA user_version=17'); legacy.close();
  store = new BotStore(filename);
  expect(store.getCompanion(DEFAULT_BOT_COMPANION_ID)).toMatchObject({ activePersonaId: 'default', persona: builtinBotCompanion(DEFAULT_BOT_COMPANION_ID)!.persona });
  expect(store.listPersonaTemplates(DEFAULT_BOT_COMPANION_ID).items.some(item => item.id === 'custom-current')).toBe(false);
  expect(store.getCompanion('custom')!.persona).toBe('保留这份初始人格。');
});

it('atomically activates edits and renames stable templates while preserving prompts in other companions', () => {
  const exact = '  自定义人格\n完整保留空行和末尾空格。  ';
  const first = store.savePersonaTemplate(DEFAULT_BOT_COMPANION_ID, { name: '工作中的我', prompt: exact });
  expect(store.getCompanion(DEFAULT_BOT_COMPANION_ID)!.activePersonaId).toBe('default');
  store.activatePersonaTemplate(DEFAULT_BOT_COMPANION_ID, first.id);
  expect(store.getCompanion(DEFAULT_BOT_COMPANION_ID)).toMatchObject({ activePersonaId: first.id, persona: exact });
  const renamed = store.savePersonaTemplate(DEFAULT_BOT_COMPANION_ID, { id: first.id, name: '新的名称', prompt: '下一条消息使用的版本' });
  expect(renamed.id).toBe(first.id); expect(renamed.name).toBe('新的名称');
  expect(store.getCompanion(DEFAULT_BOT_COMPANION_ID)!.persona).toBe(renamed.prompt);
  store.updateCompanion(DEFAULT_BOT_COMPANION_ID, { name: '只修改昵称' });
  expect(store.getCompanion(DEFAULT_BOT_COMPANION_ID)).toMatchObject({ name: '只修改昵称', activePersonaId: first.id, persona: renamed.prompt });
  store.updateCompanion(DEFAULT_BOT_COMPANION_ID, { name: '兼容旧编辑器', persona: '旧接口的明确人格修改' });
  expect(store.getPersonaTemplate(DEFAULT_BOT_COMPANION_ID, first.id).prompt).toBe('旧接口的明确人格修改');
  expect(store.getCompanion('custom')!.persona).toBe('保留这份初始人格。');
  expect(() => store.getPersonaTemplate('custom', first.id)).toThrow('不存在');
});

it('restores the seed and retains new custom templates', () => {
  const original = builtinBotPersonaTemplates(DEFAULT_BOT_COMPANION_ID)[0]!;
  store.savePersonaTemplate(DEFAULT_BOT_COMPANION_ID, { id: original.id, name: '已改的内置名称', prompt: '已改的内置内容', activate: true });
  expect(store.getPersonaTemplate(DEFAULT_BOT_COMPANION_ID, original.id).modified).toBe(true);
  expect(store.restorePersonaTemplates(DEFAULT_BOT_COMPANION_ID, original.id)).toMatchObject({ name: original.name, prompt: original.prompt, modified: false });
  expect(store.getCompanion(DEFAULT_BOT_COMPANION_ID)!.activePersonaId).toBe('default');
  const custom = store.savePersonaTemplate(DEFAULT_BOT_COMPANION_ID, { name: '我的模板', prompt: '保留我的模板', activate: true });
  const filename = store.filename; store.close(); store = new BotStore(filename);
  store.restorePersonaTemplates(DEFAULT_BOT_COMPANION_ID);
  expect(store.listPersonaTemplates(DEFAULT_BOT_COMPANION_ID)).toMatchObject({ activeId: 'default' });
  expect(store.getPersonaTemplate(DEFAULT_BOT_COMPANION_ID, original.id).prompt).toBe(original.prompt);
  expect(store.getPersonaTemplate(DEFAULT_BOT_COMPANION_ID, custom.id).prompt).toBe('保留我的模板');
  expect(() => store.deletePersonaTemplate(DEFAULT_BOT_COMPANION_ID, 'default')).toThrow('默认人格不能删除');
  expect(() => store.restorePersonaTemplates(DEFAULT_BOT_COMPANION_ID, custom.id)).toThrow('只能恢复');
});

it('deletes the active custom template with a valid default fallback and enforces limits without partial writes', () => {
  const active = store.savePersonaTemplate('custom', { name: '暂用', prompt: '暂用人格', activate: true });
  store.deletePersonaTemplate('custom', active.id);
  expect(store.getCompanion('custom')).toMatchObject({ activePersonaId: 'default', persona: '保留这份初始人格。' });
  for (let i = 1; i < BOT_PERSONA_TEMPLATE_LIMIT; i++) store.savePersonaTemplate('custom', { name: `模板 ${i}`, prompt: `人格 ${i}` });
  expect(store.listPersonaTemplates('custom').items).toHaveLength(BOT_PERSONA_TEMPLATE_LIMIT);
  expect(() => store.savePersonaTemplate('custom', { name: '超额', prompt: '不得保存', activate: true })).toThrow('最多保存');
  expect(store.getCompanion('custom')!.activePersonaId).toBe('default');
  expect(() => store.savePersonaTemplate('custom', { id: 'default', name: 'n'.repeat(81), prompt: '不改' })).toThrow('模板名称');
  expect(() => store.savePersonaTemplate('custom', { id: 'default', name: '不改', prompt: 'p'.repeat(24001) })).toThrow('24000');
  expect(() => store.savePersonaTemplate('custom', { id: 'missing', name: '不改', prompt: '不改' })).toThrow('不存在');
  expect(store.getPersonaTemplate('custom', 'default').prompt).toBe('保留这份初始人格。');
});

it('rolls back an active template edit if its companion prompt cannot commit', () => {
  const current = store.getPersonaTemplate('custom', 'default');
  store.taskTransaction(sql => sql.prepare("CREATE TRIGGER reject_persona_change BEFORE UPDATE OF persona ON bot_companions WHEN NEW.id='custom' BEGIN SELECT RAISE(ABORT,'fixture write failure'); END").run());
  expect(() => store.savePersonaTemplate('custom', { id: 'default', name: '不能只提交名字', prompt: '不能只提交模板' })).toThrow('fixture write failure');
  expect(store.getPersonaTemplate('custom', 'default')).toEqual(current);
  expect(store.getCompanion('custom')).toMatchObject({ activePersonaId: 'default', persona: current.prompt });
});

it('exposes the persona protocol through BotService and a name-only update cannot overwrite an activation', async () => {
  const service = Object.create(BotService.prototype) as BotService;
  Object.assign(service, { store, starting: Promise.resolve(), closed: false, changed: vi.fn() });
  const saved = await service.handle({ type: 'companion.personas.save', companionId: 'custom', name: '执行模式', prompt: '已激活新的人格', activate: true });
  expect(saved.personas!.activeId).toBe(saved.persona!.id);
  await service.handle({ type: 'companion.update', companionId: 'custom', name: '新昵称' });
  expect(store.getCompanion('custom')!.persona).toBe('已激活新的人格');
  expect((await service.handle({ type: 'companion.personas.get', companionId: 'custom', id: saved.persona!.id })).persona!.prompt).toBe('已激活新的人格');
  await service.handle({ type: 'companion.personas.delete', companionId: 'custom', id: saved.persona!.id });
  expect((await service.handle({ type: 'companion.personas.list', companionId: 'custom' })).personas!.activeId).toBe('default');
  expect(botRequestSchema.safeParse({ type: 'companion.update', companionId: 'custom', name: '有效昵称' }).success).toBe(true);
  expect(botRequestSchema.safeParse({ type: 'companion.personas.save', companionId: 'custom', name: '有效模板', prompt: ' ' }).success).toBe(false);
});
