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
  expect(BUILTIN_BOT_COMPANIONS.find(c=>c.id==='builtin-dafeiyu')!.persona).toContain('这就是天幻呀');
  expect(BUILTIN_BOT_COMPANIONS.find(c=>c.id==='claude')!.persona).toContain('和大肥鱼很要好');
  expect(builtinBotPersonaTemplates('custom')).toEqual([]);
});
