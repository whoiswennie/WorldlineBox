import { z } from 'zod';
import { categoryCommand, extensionThemeId as userId, THEME_FILE_MAX_BYTES, themeExtensionSchema, USER_THEME_NAME_MAX, USER_THEMES_MAX } from './theme-extension';
import { companionImageSource } from './companion-portrait';

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const opacity = z.number().min(0).max(1);
const level = z.number().int().min(0).max(3);
const name = z.string().trim().min(1).max(USER_THEME_NAME_MAX);
const inputFile = {
  json: z.string().min(1).max(THEME_FILE_MAX_BYTES).optional().describe('完整主题 JSON 字符串'),
  workspacePath: z.string().min(1).max(2000).optional().describe('当前工作区内的相对文件路径'),
  attachmentId: z.string().min(1).max(160).optional().describe('可读的聊天附件 ID'),
};
const colors = z.strictObject({
  window: hex, pane: hex, main: hex, card: hex, raised: hex, canvas: hex, border: hex,
  primary: hex, secondary: hex, accent: hex, accentSoft: hex, danger: hex,
}).partial();
export type BoxColors = z.infer<typeof colors>;

const settings = z.strictObject({
  theme: z.enum(['light', 'dark', 'system']).describe('明暗模式，独立于主题皮肤'),
  profile: z.string().trim().min(1).max(100).describe('内置或用户主题 ID、名称或简称，如 水墨丹青'),
  accent: hex,
  newUI: z.boolean(),
  fontSize: z.enum(['compact', 'default', 'comfortable', 'large']),
  shadowSize: z.number().int().min(0).max(100),
  shadowIntensity: z.number().int().min(0).max(100),
  cornerRadius: level,
  menuAcrylic: level,
  inspectorCardFeel: z.boolean().describe('侧边栏预览卡片动效'),
  backgroundEnabled: z.boolean(),
  backgroundMotion: z.boolean(),
  backgroundSound: z.boolean(),
  backgroundMode: z.enum(['cover', 'fill', 'tile']),
  skinOpacity: opacity.describe('内置皮肤不透明度，0.4 表示 40%'),
  imageOpacity: opacity.describe('个人背景图不透明度'),
  showInMainPanel: z.boolean(),
  panelOpacity: z.number().min(0.3).max(1),
});

export const boxAppearance = settings.partial().extend({
  search: z.string().trim().max(100).optional().describe('按主题名称、ID 或分类搜索，可与 categoryId 组合'),
  categoryId: z.string().min(1).max(60).optional().describe('仅列出指定分类的主题'),
  category: categoryCommand.optional().describe('仅管理扩展分类。创建、改名、删除或移动扩展主题。删除分类保留主题。'),
  backgroundImage: companionImageSource.nullable().optional().describe('背景图优先于皮肤。用图片附件或工作区图片替换，null 移除'),
  resetColors: z.boolean().optional().describe('还原当前主题的自定义颜色草稿'),
  colors: colors.optional().describe('按字段调整自定义色，均为 #RRGGBB'),
  colorMode: z.enum(['light', 'dark', 'both']).optional().describe('颜色编辑目标，默认当前实际明暗模式'),
  userTheme: z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('spec') }),
    z.strictObject({ action: z.literal('import'), ...inputFile }),
    z.strictObject({ action: z.literal('update'), id: userId, ...inputFile }),
    z.strictObject({ action: z.literal('export'), id: userId }),
    z.strictObject({ action: z.literal('saveAs'), name }),
    z.strictObject({ action: z.literal('rename'), id: userId, name }),
    z.strictObject({ action: z.literal('delete'), id: userId }),
  ]).optional().describe('spec 查看制作规范，import 新建并选中，update 按扩展 ID 更新。json、workspacePath、attachmentId 三选一。export 导出完整主题，saveAs 从选中主题新建副本，rename 改名，delete 删除'),
});

export type BoxAppearance = z.infer<typeof boxAppearance>;

// Results describe the applied selection. Never echo file paths, image data or commands.
export const boxAppearanceResult = settings.partial().extend({
  accent: z.string().max(32),
  resolved: z.enum(['light', 'dark']),
  profileName: z.string().max(100),
  baseProfile: z.string().max(100),
  hasBackgroundImage: z.boolean(),
  backgroundSource: z.enum(['image', 'theme', 'none']),
  soundAvailable: z.boolean(),
  colorOverrides: z.strictObject({ light: colors, dark: colors }),
  hasColorDraft: z.boolean(),
  availableProfiles: z.array(z.strictObject({ id: z.string().max(100), name: z.string().max(100), animated: z.boolean(), categoryId: z.string().max(60) })).max(128),
  userThemes: z.array(z.strictObject({ id: userId, name: z.string().max(40), base: z.string().max(100), categoryId: z.string().max(60) })).max(USER_THEMES_MAX),
  categories: z.array(z.strictObject({ id: z.string().max(60), name: z.string().max(100), builtin: z.boolean() })).max(128),
  changedCategoryId: z.string().max(60),
  extension: themeExtensionSchema,
  profileKind: z.enum(['builtin', 'extension']),
  accentPresets: z.array(z.strictObject({ id: z.string().max(40), hex })).max(32),
}).partial();

export type BoxAppearanceResult = z.infer<typeof boxAppearanceResult>;
