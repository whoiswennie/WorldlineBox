import type { PortraitCrop } from './companion-portrait';
import { LEGACY_BUILTIN_BOTS, LEGACY_DEEPSEEK_APPEARANCES } from './builtin-bot-legacy';
import { BUILTIN_CHARACTER_PERSONAS } from './builtin-character-personas';

export const DEFAULT_BOT_COMPANION_ID = 'builtin-dafeiyu';
export const YACHIYO_BOT_COMPANION_ID = 'yachiyo-runami';
export interface BotPortrait {
  url: string;
  crop?: PortraitCrop;
}
export interface BuiltinBotCompanion {
  id: string; name: string; persona: string; summary: string;
  portrait: BotPortrait; referenceImage?: string;
  referenceImages?: readonly { label: string; url: string }[];
}

const miniReference = 'companion-bot/builtins/dafeiyu/power-save-reference.jpg';

/** Character identity is independent of the selected provider, visual mode and native DSH session. */
export const BUILTIN_BOT_COMPANIONS: readonly BuiltinBotCompanion[] = [
  {
    id: DEFAULT_BOT_COMPANION_ID, name: '大肥鱼', summary: 'DeepSeek 鲸鱼伙伴 · 聪明可靠，带一点小傲娇',
    persona: BUILTIN_CHARACTER_PERSONAS[DEFAULT_BOT_COMPANION_ID]!,
    portrait: { url: LEGACY_DEEPSEEK_APPEARANCES.normal.portrait },
    referenceImage: LEGACY_DEEPSEEK_APPEARANCES.normal.referenceImage,
    referenceImages: [
      ...(LEGACY_DEEPSEEK_APPEARANCES.normal.referenceImage ? [{ label: '常规形象', url: LEGACY_DEEPSEEK_APPEARANCES.normal.referenceImage }] : []),
      { label: '迷你形象', url: miniReference },
    ],
  },
  ...LEGACY_BUILTIN_BOTS.map(item => ({ ...item, persona: BUILTIN_CHARACTER_PERSONAS[item.id]!, portrait: { url: item.portrait } })),
  {
    id: 'claude', name: 'Claude', summary: '橙发书卷少女 · 温柔慢热，熟悉后有一点轻巧的幽默。与大肥鱼是很要好的朋友。',
    persona: BUILTIN_CHARACTER_PERSONAS.claude!, portrait: { url: 'companion-bot/builtins/claude/portrait.png' },
    referenceImage: 'companion-bot/builtins/claude/reference.png',
    referenceImages: [
      { label: '形象三视图', url: 'companion-bot/builtins/claude/reference.png' },
      { label: '全身立绘', url: 'companion-bot/builtins/claude/standing.png' },
      { label: '原始形象设定', url: 'companion-bot/builtins/claude/user-reference.png' },
    ],
  },
  {
    id: YACHIYO_BOT_COMPANION_ID, name: '月见八千代', summary: '月读管理者兼顶级主播 · 元气温柔，喜欢守望每个人的创作。',
    persona: BUILTIN_CHARACTER_PERSONAS[YACHIYO_BOT_COMPANION_ID]!,
    portrait: { url: 'companion-call/yachiyo/portrait.png', crop: { x: 0.88, y: 0.045, zoom: 1.24 } },
  },
];

export function builtinBotCompanion(id: string): BuiltinBotCompanion | undefined {
  return BUILTIN_BOT_COMPANIONS.find(item => item.id === id);
}
