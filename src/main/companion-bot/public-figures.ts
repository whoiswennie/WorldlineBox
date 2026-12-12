import { createHash } from 'node:crypto';
import type { PublicFigures } from '../../shared/companion-bot';
import type { BotCompanion } from './types';
import type { BotStore } from './store';
import { imageBytes, profileImage } from './companion-management';

type Sheet = Pick<PublicFigures, 'visual' | 'figures'>;
const key = (id:string) => 'companion-figures:' + id;

// Artwork is loaded on demand. Do not attach original images to every chat
// snapshot, context prompt, directory listing or memory maintenance call.
export function publicFigures(store: BotStore, person: BotCompanion): PublicFigures {
  const raw = store.getMetadata(key(person.id)) || '';
  const sheet: Sheet = raw ? JSON.parse(raw) : { visual:'', figures:[] };
  const revision = createHash('sha256').update(JSON.stringify([person.id, person.profile])).update(raw).digest('hex');
  return { ...sheet, summary:person.profile?.summary ?? '', revision };
}

export function storeFigures(store: BotStore, id:string, {visual,figures}:Sheet) {
  if (figures.some(item => item.image.length > 2796240)) throw Error('形象图过大，请缩小后保存。');
  if (new Set(figures.map(item => item.label)).size !== figures.length) throw Error('请给每张形象图不同的名称。');
  store.setMetadata(key(id), JSON.stringify({visual,figures}));
}

export async function uploadedImage(image: string) {
  const buffer = imageBytes(image);
  if (buffer.length > 2 * 1024 * 1024) throw Error('请选择不超过 2 MiB 的图片。');
  return profileImage(buffer, 'avatar');
}

export async function savePublicFigures(store: BotStore, person:BotCompanion, data:PublicFigures) {
  const before = publicFigures(store, person);
  const conflict = '角色档案已更新，请重新打开后编辑。';
  if (data.revision !== before.revision) throw Error(conflict);
  if (person.profile?.kind === 'existing' && !data.summary) throw Error('请保留作品角色的公开简介。');
  const figures: Sheet['figures'] = [];
  // Decode one bounded image at a time and never recompress unmodified artwork.
  for (const {label,image} of data.figures) {
    const unchanged = before.figures.some(item => item.image === image);
    figures.push({label, image: unchanged ? image : await uploadedImage(image)});
  }
  return store.taskTransaction(() => {
    const current = store.getCompanion(person.id);
    if (!current || publicFigures(store, current).revision !== before.revision) throw Error(conflict);
    storeFigures(store, person.id, {visual:data.visual, figures});
    if (data.summary !== before.summary) {
      store.updateCompanion(person.id, {name:current.name,
        profile:data.summary ? {kind:'original', ...current.profile, summary:data.summary} : null});
    }
    return publicFigures(store, store.getCompanion(person.id)!);
  });
}
