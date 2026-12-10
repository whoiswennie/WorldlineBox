import { builtinBotCompanion } from './builtin-bot-companions';

export interface BuiltinBotPersonaTemplate {
  readonly id: string;
  readonly name: string;
  readonly prompt: string;
}

export function builtinBotPersonaTemplates(companionId: string): readonly BuiltinBotPersonaTemplate[] {
  const character = builtinBotCompanion(companionId);
  return character ? [{ id: 'default', name: '默认人格', prompt: character.persona }] : [];
}
