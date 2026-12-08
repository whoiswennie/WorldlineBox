import type { NativeImage } from 'electron';
import sharp from 'sharp';
import { BOT_PRESENCE_MAX_CLIP_BYTES } from '../../shared/companion-bot-media';

/** Match the physical bitmap behind Electron's representation, including displays whose
 * NativeImage size is expressed in DIP. Never enlarge a smaller operating-system capture. */
export async function encodePresenceStill(image: NativeImage, bounds: { width: number; height: number }) {
  const scaleFactor = Math.max(1, ...image.getScaleFactors());
  const bytes = image.toBitmap({ scaleFactor }), size = image.getSize(scaleFactor);
  const pixels = bytes.length / 4;
  const width = Math.round(Math.sqrt(pixels * size.width / size.height)), height = Math.round(pixels / width);
  const input = width > 0 && height > 0 && width * height === pixels
    ? sharp(bytes, { raw: { width, height, channels: 4 } }).removeAlpha().recomb([[0,0,1],[0,1,0],[1,0,0]])
    : sharp(image.toPNG({ scaleFactor }));
  const pipeline = input.resize({ ...bounds, fit: 'inside', withoutEnlargement: true });
  const encoded = await pipeline.clone().jpeg({ quality: 90, chromaSubsampling: '4:4:4' }).toBuffer();
  if (encoded.length <= BOT_PRESENCE_MAX_CLIP_BYTES) return encoded;
  return pipeline.jpeg({ quality: 78, chromaSubsampling: '4:2:0' }).toBuffer();
}

/** The VCP bridge admits at most four MiB for the whole visual page. Explicit single-record
 * reads preserve the original encoded detail whenever it already fits the transport. */
export async function presenceDetail(original: Buffer, crop?: { x:number; y:number; width:number; height:number }) {
  const maxBytes = 4 * 1024 * 1024;
  const info = await sharp(original).metadata();
  let bytes = original;
  if (crop) {
    const left = Math.min(info.width - 1, Math.round(info.width * crop.x));
    const top = Math.min(info.height - 1, Math.round(info.height * crop.y));
    const width = Math.min(info.width - left, Math.max(1, Math.round(info.width * crop.width)));
    const height = Math.min(info.height - top, Math.max(1, Math.round(info.height * crop.height)));
    bytes = await sharp(original).extract({ left, top, width, height }).jpeg({quality:92,chromaSubsampling:'4:4:4'}).toBuffer();
  }
  if ((crop || info.format === 'jpeg') && bytes.length <= maxBytes) return bytes;
  for (const edge of [3840, 2880, 1920]) {
    const jpeg = await sharp(bytes).resize({width:edge,height:edge,fit:'inside',withoutEnlargement:true})
      .jpeg({quality:86,chromaSubsampling:edge === 3840 ? '4:4:4' : '4:2:0'}).toBuffer();
    if (jpeg.length <= maxBytes) return jpeg;
  }
  return sharp(bytes).resize({width:1280,height:1280,fit:'inside',withoutEnlargement:true}).jpeg({quality:78}).toBuffer();
}
