import { setTimeout as delay } from 'node:timers/promises';

// Scanner/indexer handles often omit FILE_SHARE_DELETE on recently extracted
// executables. Retry only the Windows sharing/access errors, for a bounded time.
export const WINDOWS_FILE_RETRY_DELAYS = [50, 100, 200, 400, 800, 1000, 1000] as const;
export function isFileBusyError(error: unknown): boolean {
  return ['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException | undefined)?.code ?? '');
}

export async function retryFileOperation<T>(work: () => Promise<T>, options: {
  signal?: AbortSignal; delays?: readonly number[]; platform?: NodeJS.Platform;
} = {}): Promise<T> {
  const waits = options.delays ?? WINDOWS_FILE_RETRY_DELAYS;
  for (let attempt = 0; ; attempt++) {
    options.signal?.throwIfAborted();
    try { return await work(); }
    catch (error) {
      if ((options.platform ?? process.platform) !== 'win32' || !isFileBusyError(error) || attempt >= waits.length) throw error;
      await delay(waits[attempt], undefined, { signal: options.signal });
    }
  }
}
