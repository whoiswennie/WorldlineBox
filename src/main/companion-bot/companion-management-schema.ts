import { portraitCropSchema } from '../../shared/companion-portrait';
import { z } from 'zod';
import { BOT_GROUP_MEMBER_LIMIT, botWorkerConcurrencySchema, companionCardSettings, characterProfileSchema, profileName, profilePrompt } from '../../shared/companion-bot';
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
const imageSource = z.union([
  z.strictObject({ attachmentId: id.describe('本轮可读取的聊天图片附件 ID') }),
  z.strictObject({ workspacePath: z.string().min(1).max(2000).describe('自己工作区内图片的相对路径') }),
]);
const fields = {
  profile:characterProfileSchema.optional(), previewReceipt:z.string().length(64).optional(), name: profileName.optional(), prompt: profilePrompt.optional(), workerConcurrency: botWorkerConcurrencySchema.optional(),
  crop: portraitCropSchema.optional().describe('单独提交可重新裁切伙伴现有头像。'),
  avatar: imageSource.nullable().optional().describe('PNG、JPEG 或 WebP 图片。null 恢复幻的头像'),
};
export const managementInput = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('create'), ...fields, name: profileName, profile: characterProfileSchema, prompt:profilePrompt.refine(value=>!!value.trim()) }),
  z.strictObject({ operation: z.literal('update'), companionId: id, ...fields }),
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
  operation: z.enum(['create','read','update','delete','delete_many','delete_status','preview_avatar']), companionIds:z.array(id).max(64).optional(), companionId: id.optional(), ...fields,
});
// The published tool schema has an object root for native model adapters.
export function toolParameters(schema: z.ZodType) {
  const json = z.toJSONSchema(schema, { io: 'input' });
  delete json.$schema;
  return json;
}
