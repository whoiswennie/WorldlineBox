import { z } from 'zod';

export const THEME_PROFILE_IDS = [
  'worldlinebox', 'vscode', 'soft', 'whale-fantasy', 'shuimo-danqing',
  'midnight', 'mist', 'sand', 'forest', 'indigo', 'rose', 'ocean', 'copper', 'ink', 'lilac', 'citrus', 'paper',
  'slate', 'film', 'mono', 'blush', 'olive', 'charcoal', 'silver', 'graphite', 'smoke', 'ash', 'notion', 'onedark',
  'code', 'azure', 'teal', 'jade', 'amber', 'orchid', 'coral',
] as const;

export type ThemeProfileId = (typeof THEME_PROFILE_IDS)[number];
export const CUSTOM_THEME_COLOR_TOKENS = [
  '--ui-surface-canvas',
  '--ui-surface-pane',
  '--ui-surface-raised',
  '--ui-surface-raised-subtle',
  '--ui-surface-overlay',
  '--ui-surface-scrim',
  '--ui-surface-hover',
  '--ui-surface-pressed',
  '--ui-surface-selected',
  '--ui-surface-disabled',
  '--ui-content-primary',
  '--ui-content-secondary',
  '--ui-content-tertiary',
  '--ui-content-disabled',
  '--ui-content-inverse',
  '--ui-content-on-accent',
  '--ui-content-accent',
  '--ui-border-divider',
  '--ui-border-subtle',
  '--ui-border-control',
  '--ui-border-focus',
  '--ui-border-selection',
  '--ui-border-danger',
  '--ui-action-accent',
  '--ui-action-accent-hover',
  '--ui-action-accent-pressed',
  '--ui-action-accent-soft',
  '--ui-action-hover',
  '--ui-action-pressed',
  '--ui-action-selected',
  '--ui-action-disabled',
  '--ui-action-danger',
  '--ui-action-danger-hover',
  '--ui-status-info',
  '--ui-status-info-surface',
  '--ui-status-info-content',
  '--ui-status-success',
  '--ui-status-success-surface',
  '--ui-status-success-content',
  '--ui-status-warning',
  '--ui-status-warning-surface',
  '--ui-status-warning-content',
  '--ui-status-danger',
  '--ui-status-danger-surface',
  '--ui-status-danger-content',
] as const;

export type CustomThemeColorToken = (typeof CUSTOM_THEME_COLOR_TOKENS)[number];

/**
 * Islands surface overrides (a93). Built-in profiles derive these surfaces
 * from canvas/pane/raised in CSS; a custom theme may pin them directly.
 * They are optional (not part of the profile token map) and only take effect
 * when set — see the `[style*="--ui-island-…"]` rules in styles.css.
 */
export const CUSTOM_THEME_ISLAND_TOKENS = [
  '--ui-island-backdrop',
  '--ui-island-canvas',
  '--ui-island-card',
  '--ui-island-border',
  '--ui-island-select',
] as const;
export type CustomThemeIslandToken = (typeof CUSTOM_THEME_ISLAND_TOKENS)[number];
export type CustomThemeOverrideToken = CustomThemeColorToken | CustomThemeIslandToken;
export const CUSTOM_THEME_OVERRIDE_TOKENS: readonly CustomThemeOverrideToken[] = [
  ...CUSTOM_THEME_COLOR_TOKENS,
  ...CUSTOM_THEME_ISLAND_TOKENS,
];
export type CustomThemeMode = 'light' | 'dark';

const customThemeColorValueSchema = z
  .string()
  .trim()
  .max(11)
  .regex(
    /^(?:#[0-9a-f]{3,4}|#[0-9a-f]{6}|#[0-9a-f]{8}|transparent)$/iu,
    'Theme values must be bounded hex colors or transparent.',
  );

const customThemeOverridesShape = Object.fromEntries(
  CUSTOM_THEME_OVERRIDE_TOKENS.map((token) => [
    token,
    customThemeColorValueSchema.optional(),
  ]),
);

/** Strictly rejects unknown CSS variable names, including non-color tokens. */
export const customThemeOverridesSchema = z.strictObject(
  customThemeOverridesShape,
);

export const THEME_CATEGORY_LIMIT = 48;
const categoryId = z.string().regex(/^category-[a-z0-9-]{1,40}$/);
const categoryName = z.string().trim().min(1).max(24);
export const extensionCategorySchema = z.strictObject({ id: categoryId, name: categoryName });
export const extensionThemeId = z.string().regex(/^user-[a-z0-9-]{1,40}$/);
export const categoryCommand = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create'), name: categoryName }),
  z.strictObject({ action: z.literal('rename'), id: categoryId, name: categoryName }),
  z.strictObject({ action: z.literal('delete'), id: categoryId }),
  z.strictObject({ action: z.literal('move'), themeId: extensionThemeId, id: categoryId.nullable().describe('目标扩展分类 ID，null 移至未分类') }),
]);
export type ThemeCategoryCommand = z.infer<typeof categoryCommand>;
export const USER_THEME_NAME_MAX = 40;
export const USER_THEMES_MAX = 48;
export const THEME_FILE_MAX_BYTES = 64 * 1024;

export const themeExtensionSchema = z.strictObject({
  format: z.literal('worldlinebox.theme'),
  version: z.literal(1),
  name: z.string().trim().min(1).max(USER_THEME_NAME_MAX),
  base: z.enum(THEME_PROFILE_IDS),
  light: customThemeOverridesSchema,
  dark: customThemeOverridesSchema,
});
export type ThemeExtension = z.infer<typeof themeExtensionSchema>;

export const themeExample: ThemeExtension = {
  format: 'worldlinebox.theme', version: 1, name: '月海', base: 'soft',
  light: { '--ui-action-accent': '#3865b4', '--ui-surface-pane': '#edf4ff', '--ui-content-primary': '#162a49' },
  dark: { '--ui-action-accent': '#98bcff', '--ui-surface-pane': '#16233b', '--ui-content-primary': '#e7f1ff' },
};

export function parseThemeFile(text: string): ThemeExtension {
  if (new TextEncoder().encode(text).length > THEME_FILE_MAX_BYTES) throw Error('主题文件不能超过 64 KiB。');
  let data: unknown;
  try { data = JSON.parse(text.replace(/^\uFEFF/u, '')); }
  catch { throw Error('请提供 UTF-8 编码的 JSON 主题文件。'); }
  const parsed = themeExtensionSchema.safeParse(data);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const field = [...issue.path, ...(issue.code === 'unrecognized_keys' ? issue.keys.slice(0, 1) : [])].join('.').slice(0, 80);
    throw Error('主题文件字段无效' + (field ? '（' + field + '）' : '') + '，请核对制作规范。');
  }
  return parsed.data;
}

export const themeSpecification = {
  file: 'UTF-8 JSON，建议后缀 .wlb-theme.json，最大 64 KiB。',
  fields: '根对象仅含 format、version、name、base、light、dark。名称 1–40 字符。base 用内置主题 ID，继承其配色和内置背景。两个模式都要提供，未改的模式写 {}。',
  colors: '仅用下列颜色键。值为 #RGB、#RGBA、#RRGGBB、#RRGGBBAA 或 transparent。建议同时设计亮暗模式，并检查文字与背景的对比度。禁止路径、URL、脚本和 CSS 表达式。',
  authoring: '新建可直接用 userTheme.action=import 传 json 字符串或 workspacePath、attachmentId。import 生成独立 ID。修改先 export 读取原文件，保留未改字段，再用 update 指定扩展 id 和完整文件。内置主题只允许选用或作为 base。',
  categories: '分类是本机目录信息，不写入主题文件。用 category.action=create 新建扩展分类，再 move 指定 themeId 和分类 id。内置主题和分类只读。',
  bases: THEME_PROFILE_IDS, tokens: CUSTOM_THEME_OVERRIDE_TOKENS, example: themeExample,
};
