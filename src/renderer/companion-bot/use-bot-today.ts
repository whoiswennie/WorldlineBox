import { useSyncExternalStore } from 'react';

// A single midnight timer serves all visible dates. Recheck on focus after sleep.
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
const startOfToday = () => new Date().setHours(0, 0, 0, 0);

function schedule() {
  clearTimeout(timer);
  const now = new Date();
  const delay = new Date(now).setHours(24, 0, 0, 0) - now.getTime();
  timer = setTimeout(refresh, delay);
}

function refresh() {
  schedule();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    schedule();
    window.addEventListener('focus', refresh);
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      clearTimeout(timer);
      window.removeEventListener('focus', refresh);
    }
  };
}

export function useBotToday() {
  return useSyncExternalStore(subscribe, startOfToday, startOfToday);
}
