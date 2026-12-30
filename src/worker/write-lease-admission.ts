import type { WorkerCommand, WorkerRequest } from '../shared/protocol/requests';
import { boundedWriteLibraryId } from './bounded-write-command';
import type { InteractiveScheduler } from './interactive-scheduler';
import type { LibraryService } from './library-service';
import { DEFAULT_LIBRARY_WRITE_LEASE_RETRY_INTERVAL_MS } from './library-write-coordinator';

export function destructiveBackupLibraryId(command: WorkerCommand): string | undefined {
  switch (command.type) {
    case 'asset.delete-permanent':
    case 'asset.delete-from-disk':
    case 'asset.delete-linked':
    case 'asset.purge-trash':
    case 'folder.delete-from-disk':
    case 'folder.delete-empty':
    case 'linked-folder.remove':
      return command.libraryId;
    case 'linked-folder.delete-subtree':
      // Forgetting an index does not delete source files. A reset may already
      // have quarantined its directory, so no filesystem backup target exists.
      return command.deleteFromDisk ? command.libraryId : undefined;
    default:
      return undefined;
  }
}

/** The library whose write lease this command acquires, if it acquires one. */
function writeLeaseLibraryId(command: WorkerCommand): string | undefined {
  switch (command.type) {
    case 'history.group.begin':
    case 'history.group.complete':
    case 'history.undo':
    case 'history.redo':
    case 'selection.trash':
    case 'linked-folder.create-directory':
    case 'linked-folder.rename-directory':
      return command.libraryId;
    default:
      return destructiveBackupLibraryId(command) ?? boundedWriteLibraryId(command);
  }
}

export function createWriteLeaseWaiter(
  libraryService: Pick<LibraryService, 'isLibraryOpen' | 'hasLiveWriteLease'>,
  interactiveScheduler: Pick<InteractiveScheduler, 'runWithoutAdmission'>,
) {
  const writeLeaseWaits = new Map<string, Promise<void>>();

  function isWriteLeaseTaken(libraryId: string): boolean {
    return libraryService.isLibraryOpen(libraryId) &&
      libraryService.hasLiveWriteLease(libraryId);
  }

  function whenWriteLeaseIsFree(libraryId: string): Promise<void> {
    let wait = writeLeaseWaits.get(libraryId);
    if (!wait) {
      wait = (async () => {
        while (isWriteLeaseTaken(libraryId)) {
          await new Promise<void>((resolve) =>
            setTimeout(resolve, DEFAULT_LIBRARY_WRITE_LEASE_RETRY_INTERVAL_MS));
        }
      })().finally(() => writeLeaseWaits.delete(libraryId));
      writeLeaseWaits.set(libraryId, wait);
    }
    return wait;
  }

  /**
   * `sync.run` keeps the write lease while it gives up its scheduler admission
   * for network I/O. A write admitted in that window must not wait for the
   * lease while holding the admission: the sync needs it back to finish and
   * release the lease, so neither would ever complete.
   */
  return async function waitForWriteLeaseWithoutAdmission(request: WorkerRequest): Promise<void> {
    const libraryId = writeLeaseLibraryId(request.command);
    if (!libraryId) return;
    // Check again after re-admission: the lease can be taken meanwhile.
    while (writeLeaseWaits.has(libraryId) || isWriteLeaseTaken(libraryId)) {
      await interactiveScheduler.runWithoutAdmission(
        request.requestId,
        () => whenWriteLeaseIsFree(libraryId),
      );
    }
  };
}
