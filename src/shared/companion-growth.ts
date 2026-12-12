import { z } from 'zod';

export const personaTraitLimit = 8;
export const learningDirections = ['identity', 'worldview', 'values', 'methodology', 'attitude', 'emotion', 'voice', 'principle', 'aspiration'] as const;
export const growthDirections = [...learningDirections, 'interest'] as const;
export const growthDirectionNames = {
  identity: '性格与自我定位',
  attitude: '待人态度',
  emotion: '情绪反应',
  interest: '过往兴趣记录',
  values: '价值观',
  methodology: '方法论',
  worldview: '世界观',
  voice: '语气与表达',
  principle: '做事原则',
  aspiration: '自我期许',
} as const;
export const growthActs = ['form', 'confirm', 'revise', 'release'] as const;
// Only these context-free phrases can transfer automatically between audiences.
export const growthHabits = {
  compare: '做选择时，我喜欢先比较两个具体例子。',
  explore: '我愿意亲自试试起初没看好的选项。',
  pause: '有时候我喜欢留一点安静。',
  direct: '在意的事我愿意直说。',
  playful: '我喜欢用一点玩笑打开话题。',
  attentive: '我会先留意容易被忽略的小细节。',
  question: '我愿意提出和大家不同的看法。',
  reconsider: '遇到反例时我会重新考虑原来的判断。',
  composure: '感到委屈时，我愿意缓一缓，再说出介意的地方。',
  express: '高兴或失落时，我更愿意让对方听出我的感受。',
  boundaries: '感到为难时，我会直接说清自己的界限。',
  warmth: '察觉对方拘谨时，我愿意先开口拉近距离。',
  reserve: '刚认识时，我喜欢留一点距离，慢慢熟悉。',
} as const;
export type GrowthHabit = keyof typeof growthHabits;
export const growthHabitKeys = Object.keys(growthHabits) as [GrowthHabit, ...GrowthHabit[]];
const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((s) => [...s].every(c => c.charCodeAt(0) >= 32));
export const growthInput = z
  .strictObject({
    act: z.enum(growthActs),
    direction: z.enum(learningDirections),
    baseline: line(210).optional(),
    thought: line(210),
    reason: line(240),
    next: line(150),
    quote: line(180),
    parent: z.number().int().positive().optional(),
    cardId: z.string().min(1).max(160).optional(),
    noteId: z
      .string()
      .regex(/^[a-f0-9]{64}$/u)
      .optional(),
    habit: z.enum(growthHabitKeys).optional(),
  })
  .refine((x) => !(x.cardId && x.noteId), '每次选择一件依据。')
  .refine((x) => x.act !== 'form' || (!!x.baseline && x.baseline !== x.thought && x.baseline !== x.next),
    '形成新特质时，baseline 须写出自己过去的倾向，与现在的倾向和行为有所区别。')
  .refine((x) => (x.act === 'form' ? x.parent === undefined : !!x.parent), '修订、检验或放下须指向原判断，初次认领不带 parent。');
export type GrowthInput = z.infer<typeof growthInput>;
export interface GrowthPath {
  id: string;
  templateId: string;
  name: string;
  created: string;
}
export interface GrowthRecord {
  baseline: string | null;
  legacy: boolean;
  version: number;
  previous?: string;
  roomTitle?: string;
  undone: boolean;
  id: number;
  parent: number | null;
  act: GrowthInput['act'];
  direction: typeof growthDirections[number];
  thought: string;
  reason: string;
  next: string;
  quote: string;
  secondQuote?: string;
  habit: GrowthHabit | null;
  time: string;
  checks: number;
  source: string;
  origin: string;
  room: string;
  withdrawn: boolean;
  active: boolean;
  shared: boolean;
  evidence: string[];
  changes: Array<{ action: 'share' | 'unshare' | 'undo' | 'forget'; time: string }>;
}
export const growthFilter = z.strictObject({
  direction: z.enum(growthDirections).optional(),
  query: z.string().trim().max(160).optional(),
  view: z.enum(['all', 'current', 'open', 'turning']).optional(),
  chain: z.number().int().positive().safe().optional(),
});
export type GrowthFilter = z.infer<typeof growthFilter>;
export interface GrowthPage {
  total: number;
  matches: number;
  counts: Array<{ direction: GrowthRecord['direction']; count: number }>;
  focused?: GrowthRecord;
  activePath: string;
  paths: GrowthPath[];
  path?: GrowthPath;
  seed?: string;
  current?: string;
  records: GrowthRecord[];
  directions: Array<{ id: number; checks: number; direction: GrowthInput['direction']; thought: string; next: string }>;
  before?: number;
}
