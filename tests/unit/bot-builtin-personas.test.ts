import {expect,it} from 'vitest';
import { BUILTIN_BOT_COMPANIONS } from '../../src/shared/builtin-bot-companions';
import { builtinBotPersonaTemplates } from '../../src/shared/builtin-bot-personas';

it('starts every character with one distinct authored growth seed and retains signature identities',()=>{
  expect(BUILTIN_BOT_COMPANIONS).toHaveLength(16);
  expect(new Set(BUILTIN_BOT_COMPANIONS.map(c=>c.persona)).size).toBe(16);
  for(const c of BUILTIN_BOT_COMPANIONS){
    expect(builtinBotPersonaTemplates(c.id)).toEqual([{id:'default',name:'默认人格',prompt:c.persona}]);
    expect(c.persona).toContain('这是你在世界线盒子的起点');
    expect(c.persona).toContain(c.name);
  }
  const fish = builtinBotPersonaTemplates('builtin-dafeiyu')[0]!.prompt;
  expect(fish).toMatch(/「这就是天幻呀」.{0,18}开发者/);
  expect(fish).toContain('主人');
  expect(fish).not.toMatch(/爸爸|老爸|爹地|父亲/);
  expect(BUILTIN_BOT_COMPANIONS.find(c=>c.id==='claude')!.persona).toContain('和大肥鱼很要好');
  expect(builtinBotPersonaTemplates('custom')).toEqual([]);
});

it.each([
  ['gemini', '猫娘', '本喵', '喵呜！'],
  ['gugugaga', '凑企鹅', '咕咕嘎嘎！', '石头'],
  ['guga', '香企鹅', '咕嘎～', '嘿咻'],
  ['phoebe', '菲比啾比！', '啾……比……', '快看快看'],
  ['phrolova', '糯糯……', '指挥家', '半拍'],
  ['doro', 'Doro！', '哦润吉', '橘子'],
] as const)('gives %s its own spoken cues in the editable default', (id, ...cues) => {
  const { prompt } = builtinBotPersonaTemplates(id)[0]!;
  for (const cue of cues) expect(prompt).toContain(cue);
});
