import { setTimeout as delay } from 'node:timers/promises';
import type { WebContents } from 'electron';

const previews = new WeakMap<WebContents, NodeJS.Timeout>();

// A hidden WebContentsView on Windows can have valid layout but no compositor
// surface. Keep it painting only while frames are being requested. Do not change
// the visibility, bounds or focus of a tab, or attach a second debugger.
async function paint(contents: WebContents) {
  const previous = previews.get(contents);
  if (!previous && !contents.getBackgroundThrottling()) return;
  if (previous) clearTimeout(previous);
  else contents.setBackgroundThrottling(false);
  previews.set(contents, setTimeout(() => {
    previews.delete(contents);
    if (!contents.isDestroyed()) contents.setBackgroundThrottling(true);
  }, 1300).unref());
  if (!previous) await delay(100);
}

export function companionPreview(contents: WebContents, available: () => boolean) {
  return async (large: boolean) => {
    if (contents.isDestroyed() || !available()) return;
    const url = contents.getURL();
    if (!/^https?:\/\//i.test(url)) return;
    await paint(contents);
    if (contents.isDestroyed() || !available() || contents.getURL() !== url) return;
    const image = await contents.capturePage(undefined, { stayHidden: true, stayAwake: true }).catch(() => undefined);
    if (!image || image.isEmpty() || contents.isDestroyed() || !available() || contents.getURL() !== url) return;
    const { width, height } = image.getSize();
    const scale = Math.min(1, (large ? 1440 : 640) / width, (large ? 1000 : 440) / height);
    const frame = scale < 1 ? image.resize({ width: Math.max(1, Math.round(width * scale)), quality: 'good' }) : image;
    return 'data:image/jpeg;base64,' + frame.toJPEG(large ? 82 : 68).toString('base64');
  };
}
