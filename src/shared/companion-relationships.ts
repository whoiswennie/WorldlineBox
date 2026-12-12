import { z } from 'zod';

export const contactGroupName = z
  .string()
  .trim()
  .min(1)
  .max(24)
  .refine(
    (name) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name) && !/^(?:未分组|ungrouped)$/iu.test(name.normalize('NFKC')),
  );
export const relationshipKinds = [
  'acquaintance',
  'friend',
  'closeFriend',
  'family',
  'partner',
  'colleague',
  'mentor',
  'student',
  'teammate',
  'rival',
  'neighbor',
  'confidant',
] as const;
export const relationshipStances = [
  'open',
  'support',
  'candid',
  'learn',
  'guide',
  'collaborate',
  'playful',
  'careful',
  'distance',
  'rebuild',
] as const;
export type RelationshipKind = (typeof relationshipKinds)[number];
export type RelationshipStance = (typeof relationshipStances)[number];
export const relationshipKindNames = {
  'zh-CN': {
    acquaintance: '相识',
    friend: '朋友',
    closeFriend: '挚友',
    family: '家人',
    partner: '伴侣',
    colleague: '同事',
    mentor: '前辈',
    student: '学生',
    teammate: '搭档',
    rival: '对手',
    neighbor: '邻居',
    confidant: '知己',
  },
  en: {
    acquaintance: 'Acquaintance',
    friend: 'Friend',
    closeFriend: 'Close friend',
    family: 'Family',
    partner: 'Partner',
    colleague: 'Colleague',
    mentor: 'Mentor',
    student: 'Student',
    teammate: 'Teammate',
    rival: 'Rival',
    neighbor: 'Neighbor',
    confidant: 'Confidant',
  },
};
export const relationshipStanceNames = {
  'zh-CN': {
    open: '愿意了解',
    support: '主动关心',
    candid: '坦诚相待',
    learn: '虚心请教',
    guide: '耐心引导',
    collaborate: '平等协作',
    playful: '轻松打趣',
    careful: '谨慎相处',
    distance: '保持距离',
    rebuild: '重建信任',
  },
  en: {
    open: 'Get to know them',
    support: 'Offer support',
    candid: 'Speak openly',
    learn: 'Seek advice',
    guide: 'Guide patiently',
    collaborate: 'Work as equals',
    playful: 'Joke together',
    careful: 'Take it slowly',
    distance: 'Keep some distance',
    rebuild: 'Rebuild trust',
  },
};
export interface BotContactGroup {
  id: string;
  name: string;
  companionIds: string[];
}
export interface BotRelationship {
  initial?: boolean;
  id: number;
  targetId: string;
  targetName: string;
  time: string;
  kind: RelationshipKind;
  stance: RelationshipStance;
  act: 'set' | 'release';
  roomTitle?: string;
  head: boolean;
  undone: boolean;
}
export interface BotRelationships {
  path: string;
  templateName: string;
  userName: string;
  group?: { id: string; name: string };
  current: BotRelationship[];
  history: BotRelationship[];
  before?: number;
}
