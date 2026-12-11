import { stat } from 'node:fs/promises';
import sharp from 'sharp';
import { portraitRect, type PortraitCrop } from '../../shared/companion-portrait';
import { appearancePatch } from '../../shared/companion-bot';
import { contained, safeRelative } from '../dsh/files';
import { assertBotMediaPhysicalPath } from './media-service';

export async function workspaceResource(root: string, relative: string) {
  const resource = contained(root, safeRelative(relative));
  await assertBotMediaPhysicalPath(resource);
  return resource;
}

export async function profileImage(file: string | Buffer, purpose: 'avatar' | 'background') {
  const info = typeof file === 'string' ? await stat(file) : undefined;
  if (info && (!info.isFile() || info.size > 32 * 1024 ** 2)) throw Error('请选择 32 MB 以内的图片。');
  const input = sharp(file, { limitInputPixels: 48_000_000 });
  const { format } = await input.metadata();
  if (!['jpeg','png','webp'].includes(format ?? '')) throw Error('请选择 PNG、JPEG 或 WebP 图片。');
  input.autoOrient();
  if (purpose === 'avatar') {
    const data = await input.resize(1600,1600,{ fit:'inside', withoutEnlargement:true }).webp({ quality:90 }).toBuffer();
    return 'data:image/webp;base64,' + data.toString('base64');
  }
  const data = await input.resize(1600,1600,{ fit:'inside', withoutEnlargement:true }).jpeg({ quality:82 }).toBuffer();
  return appearancePatch.shape.scene.unwrap().parse('data:image/jpeg;base64,' + data.toString('base64'));
}


export function imageBytes(url: string) {
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
}

export async function cropProfileImage(source: string, crop: PortraitCrop) {
  const image = sharp(imageBytes(source), { limitInputPixels:48_000_000 });
  const { width, height } = await image.metadata();
  const rect = portraitRect(width, height, crop);
  const buffer = await image.extract(rect).resize(144,144).png().toBuffer();
  return 'data:image/png;base64,' + buffer.toString('base64');
}

export async function roundPortraitPreview(avatar: string) {
  const mask = Buffer.from('<svg width="144" height="144" xmlns="http://www.w3.org/2000/svg"><circle cx="72" cy="72" r="72" fill="white"/></svg>');
  return sharp(imageBytes(avatar)).composite([{input:mask, blend:'dest-in'}]).png().toBuffer();
}
