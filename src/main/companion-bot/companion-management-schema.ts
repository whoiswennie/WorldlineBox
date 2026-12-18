import { companionImageSource as imageSource, portraitCropSchema } from '../../shared/companion-portrait';
import { z } from 'zod';
import { appearancePatch, BOT_GROUP_MEMBER_LIMIT, botWorkerConcurrencySchema, companionAccessFields, companionCardSettings, characterProfileSchema, figureLabel, profileName, profilePrompt, userProfileFields } from '../../shared/companion-bot';
const id = z.string().min(1).max(160);
const memberIds = z.array(id).min(1).max(BOT_GROUP_MEMBER_LIMIT);
const groupFields = {
  title:z.string().trim().min(1).max(120), memberIds,
  message:z.string().trim().min(1).max(8000), recipientIds:z.array(id).max(BOT_GROUP_MEMBER_LIMIT),
  interruptReason:z.string().trim().min(1).max(240), conversationId:id, topicId:id, newTopic:z.boolean(), topicTitle:z.string().trim().min(1).max(100),
};
export const groupParameters = z.strictObject(groupFields).partial().extend({operation:z.enum(['list','create','invite','send','archive','restore','dissolve'])});
export const groupInput = z.discriminatedUnion('operation', [
  z.strictObject({ operation:z.literal('list') }),
  z.strictObject({operation:z.literal('archive'), conversationId:id}),
  z.strictObject({operation:z.literal('restore'), conversationId:id}),
  z.strictObject({operation:z.literal('dissolve'), conversationId:id}),
  z.strictObject({ operation:z.literal('create'), title:groupFields.title, memberIds, message:groupFields.message.optional(), recipientIds:groupFields.recipientIds.optional(), topicTitle:groupFields.topicTitle.optional() }),
  z.strictObject({ operation:z.literal('invite'), conversationId:id, memberIds }),
  z.strictObject({ operation:z.literal('send'), conversationId:id, message:groupFields.message, interruptReason:groupFields.interruptReason.optional(), recipientIds:groupFields.recipientIds.optional(), topicId:id.optional(), newTopic:z.boolean().optional(), topicTitle:groupFields.topicTitle.optional() }),
]);
const stickerName = z.string().trim().min(1).max(120).refine(value=>Array.from(value).every(char=>char.charCodeAt(0)>=32 && char!=='/' && char!=='\\'));
const stickerFields = { name: stickerName.optional(), description:z.string().trim().max(500).optional(), tags:z.array(z.string().trim().min(1).max(50)).max(20).optional() };
export const stickerManagement = z.discriminatedUnion('operation', [
  z.strictObject({operation:z.literal('rules')}),
  z.strictObject({operation:z.literal('inspect'),image:imageSource.optional(),stickerId:id.optional()}).refine(input=>!!input.image !== !!input.stickerId,'请选择一张来源图片或已有表情。'),
  z.strictObject({operation:z.literal('create_pack'),name:stickerName}),
  z.strictObject({operation:z.literal('rename_pack'),packId:id,name:stickerName}),
  z.strictObject({operation:z.literal('delete_pack'),packId:id}),
  z.strictObject({operation:z.literal('add'),packId:id,...stickerFields,name:stickerName,image:imageSource}),
  z.strictObject({operation:z.literal('update'),packId:id,stickerId:id,...stickerFields,image:imageSource.optional()}).refine(input=>input.name!==undefined || input.description!==undefined || input.tags!==undefined || input.image!==undefined,'请提供要更新的图片、名称、场景描述或标签。'),
  z.strictObject({operation:z.literal('delete'),packId:id,stickerId:id}),
]);
export type StickerEdit = Exclude<z.infer<typeof stickerManagement>,{operation:'rules'|'inspect'}>;
const fields = {
  visual:z.string().trim().max(800).optional().describe('公开外貌设定，写清辨识特征、服饰、姿态与不同形态，与图片相符。'),
  figures:z.array(z.strictObject({label:figureLabel, image:imageSource})).max(4).optional()
    .describe('角色档案的形象设定图，例如常规形象、三视图、迷你形象。提供后整体替换，省略保留，空数组清除。'),
  ...companionAccessFields,
  live2dFolder:z.string().min(1).max(2000).optional().describe('自己当前工作区内的 Live2D 模型相对目录'),
  appearance:appearancePatch.optional(),
  profile:characterProfileSchema.optional(), previewReceipt:z.string().length(64).optional(), name: profileName.optional(), prompt: profilePrompt.optional(), workerConcurrency: botWorkerConcurrencySchema.optional(),
  crop: portraitCropSchema.optional().describe('单独提交可重新裁切现有头像，x、y 为 0 到 1 的取景位置，zoom 为 1 到 8 的缩放倍数。'),
  avatar: imageSource.nullable().optional().describe('PNG、JPEG 或 WebP 图片。null 恢复内置原头像、自建伙伴默认头像或清空用户头像。'),
};
export const userProfileUpdate = z.strictObject({
  operation:z.literal('update'), companionId:z.literal('user'), ...userProfileFields, avatar:fields.avatar, crop:fields.crop, previewReceipt:fields.previewReceipt,
}).refine(input => input.name !== undefined || input.bio !== undefined || input.avatar !== undefined || input.crop !== undefined, '请提供要修改的用户资料。');

export const managementInput = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('create'), ...fields, name: profileName, prompt:profilePrompt.refine(value=>!!value.trim()) }),
  z.strictObject({ operation: z.literal('update'), companionId: id, ...fields, bio:userProfileFields.bio })
    .refine(input => input.companionId === 'user' || input.bio === undefined, 'bio 仅用于用户资料。'),
  z.strictObject({ operation: z.literal('preview_avatar'), name:profileName.optional(), profile:characterProfileSchema.optional(), companionId:id.optional(), avatar:imageSource.optional(), crop:portraitCropSchema.optional() }),
  z.strictObject({ operation: z.literal('read'), companionId: id }),
  z.strictObject({ operation: z.literal('delete'), companionId: id }),
  z.strictObject({ operation: z.literal('delete_status'), companionId:id }),
  z.strictObject({ operation: z.literal('delete_many'), companionIds:z.array(id).min(1).max(64) }),
]);
const modelSettings = [
  z.strictObject({ type: z.literal('call.model.import'), companionId: id, workspaceFolder: z.string().min(1).max(2000) }),
  z.strictObject({ type: z.literal('call.model.reset'), companionId: id }),
  z.strictObject({ type: z.literal('companion.background'), companionId: id, image: imageSource }),
] as const;
export const cardSettingsInput = z.strictObject({ settings: z.discriminatedUnion('type', [...companionCardSettings, ...modelSettings]) });
export type CompanionImageSource = z.infer<typeof imageSource>;

export const managementParameters = z.strictObject({
  operation: z.enum(['create','read','update','delete','delete_many','delete_status','preview_avatar']), companionIds:z.array(id).max(64).optional(), companionId: id.optional().describe('伙伴 ID，或 user 表示全局用户资料'), ...fields,
  bio:userProfileFields.bio.describe('用户的个人介绍，仅用于 update 的 user，空串清除。'),
});
// The published tool schema has an object root for native model adapters.
export function toolParameters(schema: z.ZodType) {
  const json = z.toJSONSchema(schema, { io: 'input' });
  delete json.$schema;
  return json;
}
