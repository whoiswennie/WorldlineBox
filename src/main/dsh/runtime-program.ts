import { copyTree, inventoryTree, type TreeInventory, type TreeHashCacheEntry, type TreeInventoryProgress } from './files';

// NativeExceptionLog.cs appends here on startup and on every first-chance
// exception. This is relative to the official program, never an instance Home.
export const cuaDiagnostic = 'dsh/node_modules/@deepseek-ai/dsh-cua-windows/native/bin/win-x64/dsh-cua-windows.log';

export function runtimeGeneratedFile(seal?: TreeInventory): string | undefined {
  // Never silently remove a file that was part of an existing signed-off inventory.
  return seal?.files.some(file => file.path === cuaDiagnostic) ? undefined : cuaDiagnostic;
}

export function runtimeInventory(program: string, signal?: AbortSignal, options: {
  seal?: TreeInventory;
  cache?: Map<string, TreeHashCacheEntry>;
  observe?: (progress: TreeInventoryProgress) => void;
  generated?: (path: string) => void;
} = {}) {
  const generated = runtimeGeneratedFile(options.seal);
  if (generated) options.generated?.('program/' + generated);
  return inventoryTree(program, signal, undefined, options.cache, options.observe, generated);
}

/** Copy only after verification. Never put local diagnostic text in a portable backup. */
export function copyRuntimeProgram(source: string, destination: string, signal: AbortSignal, seal?: TreeInventory) {
  const generated = runtimeGeneratedFile(seal);
  return copyTree(source, destination, { signal, skip: relative => relative === generated, concurrency: 12 });
}
