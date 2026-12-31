import { z } from 'zod';
import { discoverySchema, musicIdSchema } from './music';
import { videoToolSchema } from './bilibili';
import { botAppIdSchema, type BotAppId } from './companion-apps';
import type { BotAppItem, BotAppStep } from './companion-app-workbench';

export const boxDestinations = ['launcher','companions','newCompanion','newGroup','network','settings','schedule','world','player','plugins','capture','record','appearance','assets'] as const;
export const computerCommand = z.union([
  z.strictObject({action:z.literal('discover'),app:z.literal('music'),input:z.union([discoverySchema,
    z.strictObject({action:z.literal('tracks'),playlistId:musicIdSchema,query:z.literal(''),offset:z.int().min(0).max(10000),limit:z.literal(20)}),
    z.strictObject({action:z.literal('song_details'),trackIds:z.array(musicIdSchema).length(1)})])}),
  z.strictObject({action:z.literal('discover'),app:z.literal('video'),input:z.union([
    ...videoToolSchema.options.filter(option=>option.shape.action.value !== 'play'),
  ])}),
  z.strictObject({action:z.literal('library'),app:z.literal('asset-manager'),libraryId:z.string().min(1).max(140),
    offset:z.int().min(0).max(1000000).optional(),query:z.string().trim().min(1).max(160).optional()}),
  z.strictObject({action:z.literal('tab'),app:z.literal('browser'),tabId:z.string().min(1).max(100)}),
  z.strictObject({action:z.enum(['status','start','restart','shutdown'])}),
  z.strictObject({action:z.enum(['open','close']),app:botAppIdSchema}),
  z.strictObject({action:z.literal('search'),app:z.enum(['music','video','browser','asset-manager']),query:z.string().trim().min(1).max(160)}),
  z.strictObject({action:z.literal('inspect'),app:z.enum(['browser','asset-manager','box'])}),
  z.strictObject({action:z.literal('visit'),destination:z.enum(boxDestinations)}),
  z.strictObject({action:z.enum(['select','play']),stepId:z.string().uuid(),index:z.int().min(0).max(39)}),
]);
export type ComputerCommand = z.infer<typeof computerCommand>;
export type ComputerStep = BotAppStep & {
  by:'user'|'companion'; messageId?:string; selected?:number;
};
export interface PersonalComputer {
  companionId:string;
  revision:number;
  boot:number;
  opened: BotAppId[];
  active?:BotAppId;
  enabled:BotAppId[];
  steps:ComputerStep[];
  lastMedia?: { app:'music'|'video'; item:BotAppItem; at:number };
}

export interface ComputerScreen {
  state:PersonalComputer;
  name:string;
  contacts:Array<{id:string;name:string}>;
}
