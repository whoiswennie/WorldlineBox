import { z } from 'zod';

export const companionImageSource = z.union([
  z.strictObject({ attachmentId: z.string().min(1).max(160).describe('本轮可读取的聊天图片附件 ID') }),
  z.strictObject({ workspacePath: z.string().min(1).max(2000).describe('自己工作区内图片的相对路径') }),
]);

export const portraitCropSchema = z.strictObject({
  x: z.number().min(0).max(1).describe('水平取景位置，0 最左、1 最右'),
  y: z.number().min(0).max(1).describe('垂直取景位置，0 最上、1 最下'),
  zoom: z.number().min(1).max(8).describe('相对于最大内接正方形的放大倍数，1 到 8'),
});
export type PortraitCrop = z.infer<typeof portraitCropSchema>;
export const centeredPortrait: PortraitCrop = { x: 0.5, y: 0.5, zoom: 1 };
export const portraitSourceSchema = z.string().max(8_000_000).regex(/^data:image\/(?:png|webp|jpeg);base64,[A-Za-z0-9+/]+=*$/u);
export const portraitDraftSchema = z.strictObject({ source: portraitSourceSchema, crop: portraitCropSchema });
export type PortraitDraft = z.infer<typeof portraitDraftSchema>;

export function portraitRect(width: number, height: number, crop: PortraitCrop) {
  const side = Math.max(1, Math.round(Math.min(width, height) / crop.zoom));
  return { left: Math.round((width - side) * crop.x), top: Math.round((height - side) * crop.y), width: side, height: side };
}
