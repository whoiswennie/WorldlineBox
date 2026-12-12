const two = (value: number) => String(value).padStart(2, '0');

/** Use the same local calendar day in the picker, conversation list and background plan. */
export function localDay(date = new Date()) {
  return [String(date.getFullYear()).padStart(4, '0'), two(date.getMonth() + 1), two(date.getDate())].join('-');
}

// Compare calendar days, including short and long days at daylight-saving boundaries.
function calendarDay(date: Date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
}

export function nearbyDay(date: Date, zh: boolean, now = Date.now()): string | undefined {
  const days = calendarDay(date) - calendarDay(new Date(now));
  if (!Number.isFinite(days) || Math.abs(days) > 7) return undefined;
  if (days === 0) return zh ? '今天' : 'Today';
  if (days === 1) return zh ? '明天' : 'Tomorrow';
  if (days === -1) return zh ? '昨天' : 'Yesterday';
  if (zh && days === 2) return '后天';
  if (zh && days === -2) return '前天';
  if (days < 0) return zh ? `${-days} 天前` : `${-days} days ago`;
  return zh ? `${days} 天后` : `In ${days} days`;
}

export function localClock(date: Date, seconds = false) {
  return two(date.getHours()) + ':' + two(date.getMinutes()) + (seconds ? ':' + two(date.getSeconds()) : '');
}

export function exactLocalTime(date: Date) {
  return localDay(date) + ' ' + localClock(date, true);
}

export function botTime(date: Date, zh: boolean, now = Date.now(), seconds = false) {
  if (!Number.isFinite(date.getTime())) return '—';
  const relative = nearbyDay(date, zh, now);
  return relative ? relative + ' ' + localClock(date, seconds) : exactLocalTime(date);
}
