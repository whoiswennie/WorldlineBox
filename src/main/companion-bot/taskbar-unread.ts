import { app, nativeImage, type BrowserWindow, type NativeImage } from 'electron';

/** The desktop inbox is the durable source of truth for completed companion
 * messages. Keep the taskbar indicator derived from that same room-scoped map
 * so a task cannot be counted twice by a second notification path. */
export function companionUnreadTotal(counts: Readonly<Record<string, number>>): number {
  return Object.values(counts).reduce((total, count) => total + (Number.isSafeInteger(count) && count > 0 ? count : 0), 0);
}

export function companionUnreadBadgeLabel(count: number): string {
  return count > 99 ? '99+' : String(count);
}

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/gu, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[character] ?? character));
}

/** Build a small transparent overlay. Windows renders this image at the
 * bottom-right of the pinned taskbar icon, which gives the same glanceable
 * count as the desktop assistant without replacing the application's icon. */
export function companionUnreadBadgeImage(count: number): NativeImage | null {
  if (!Number.isSafeInteger(count) || count <= 0) return null;
  if (!nativeImage?.createFromDataURL) return null;
  const label = companionUnreadBadgeLabel(count);
  const size = label.length >= 3 ? 9 : label.length === 2 ? 11 : 14;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">` +
    `<circle cx="21" cy="21" r="10.5" fill="#e5484d" stroke="#fff" stroke-width="2"/>` +
    `<text x="21" y="21" text-anchor="middle" dominant-baseline="central" fill="#fff" font-family="Segoe UI,Arial,sans-serif" font-size="${size}" font-weight="700">${escapeXml(label)}</text></svg>`;
  const image = nativeImage.createFromDataURL(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
  return image.isEmpty() ? null : image.resize({ width: 16, height: 16 });
}

export function updateCompanionUnreadBadge(window: BrowserWindow | undefined, counts: Readonly<Record<string, number>>): number {
  const total = companionUnreadTotal(counts);
  try {
    // Linux and macOS use the application badge API. Electron currently does
    // not surface this badge on Windows, so Windows receives the overlay below.
    const setBadgeCount = (app as typeof app & { setBadgeCount?: (value: number) => boolean }).setBadgeCount;
    setBadgeCount?.(total);
    if (process.platform === 'win32' && window && !window.isDestroyed()) {
      window.setOverlayIcon(companionUnreadBadgeImage(total), total ? `有 ${total} 条伙伴任务已完成` : '');
    }
  } catch {
    // A window can be tearing down while a last inbox receipt is being saved.
    // The durable inbox remains authoritative and will restore the badge next
    // time the application starts.
  }
  return total;
}
