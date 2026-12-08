import path from "node:path";

import type { RendererRequest, WorkerCommand } from "../../shared/protocol/requests";
import type { ExternalLibraryKind, MaterializedExternalLibrarySource } from "../external-library-archive";
import { selectExternalLibrarySource } from "../external-library-picker";
import { consumeLibraryCreateLocation } from "../library-create-location";
import {
  selectOpenDirectory,
  type NativeDialogHost,
} from "../native-dialogs";

export type LibraryCommandRuntime = {
  selectDirectory: (
    dialogId: "createLibrary" | "openLibrary",
  ) => Promise<string | undefined>;
  createNativeDialogHost: () => NativeDialogHost;
  cleanupExternalSource: (sourceRootPath: string | undefined) => Promise<void>;
  getPendingEagleOpenSourcePath: () => string | undefined;
  setPendingEagleOpenSourcePath: (value: string | undefined) => void;
  getPendingBillfishOpenSourcePath: () => string | undefined;
  setPendingBillfishOpenSourcePath: (value: string | undefined) => void;
  materializeSelectedExternalLibrary: (input: {
    readonly sourcePath: string;
    readonly kind: "eagle" | "billfish";
    readonly fallbackDirectory?: string;
  }) => Promise<MaterializedExternalLibrarySource>;
  rememberExternalSource: (materialized: MaterializedExternalLibrarySource) => string;
};

export async function executeLibraryMainCommand(
  request: RendererRequest,
  runtime: LibraryCommandRuntime,
  onExternalSourceSelected?: (kind: ExternalLibraryKind) => void,
): Promise<WorkerCommand | undefined> {
  switch (request.type) {
    case "library.create.request": {
      const selectedParentPath = request.selectionToken === undefined
        ? await runtime.selectDirectory("createLibrary")
        : consumeLibraryCreateLocation(request.selectionToken);
      return selectedParentPath
        ? {
            type: "library.create",
            displayName: request.displayName,
            selectedParentPath,
          }
        : undefined;
    }
    case "library.open.request": {
      const selectedLibraryPath =
        request.libraryPath ?? (await runtime.selectDirectory("openLibrary"));
      return selectedLibraryPath
        ? {
            type: "library.open",
            selectedLibraryPath,
            ...(request.replaceExisting === true ? { replaceExisting: true } : {}),
          }
        : undefined;
    }
    case "library.recovery-report.request":
      // The Worker resolves the report path from its Main-owned library state;
      // Renderer only receives a shell acknowledgement.
      return { type: "library.recovery-report", libraryId: request.libraryId };
    case "library.inspect-eagle.request": {
      await runtime.cleanupExternalSource(runtime.getPendingEagleOpenSourcePath());
      runtime.setPendingEagleOpenSourcePath(undefined);
      await runtime.cleanupExternalSource(runtime.getPendingBillfishOpenSourcePath());
      runtime.setPendingBillfishOpenSourcePath(undefined);
      const selectedSourcePath = await selectExternalLibrarySource(
        runtime.createNativeDialogHost(),
        "open",
        "eagle",
        request.sourceKind,
      );
      if (!selectedSourcePath) return undefined;
      onExternalSourceSelected?.("eagle");
      const materialized = await runtime.materializeSelectedExternalLibrary({
        sourcePath: selectedSourcePath,
        kind: "eagle",
        fallbackDirectory: path.dirname(path.resolve(selectedSourcePath)),
      });
      const sourceRootPath = runtime.rememberExternalSource(materialized);
      return sourceRootPath
        ? {
            type: "library.inspect-eagle",
            sourceRootPath,
            ...(materialized.archivePath && materialized.extractionRoot === sourceRootPath
              ? { sourceDisplayName: path.parse(materialized.archivePath).name }
              : {}),
          }
        : undefined;
    }
    case "library.inspect-billfish.request": {
      await runtime.cleanupExternalSource(runtime.getPendingBillfishOpenSourcePath());
      runtime.setPendingBillfishOpenSourcePath(undefined);
      await runtime.cleanupExternalSource(runtime.getPendingEagleOpenSourcePath());
      runtime.setPendingEagleOpenSourcePath(undefined);
      const selectedSourcePath = await selectExternalLibrarySource(
        runtime.createNativeDialogHost(),
        "open",
        "billfish",
        request.sourceKind,
      );
      if (!selectedSourcePath) return undefined;
      onExternalSourceSelected?.("billfish");
      const materialized = await runtime.materializeSelectedExternalLibrary({
        sourcePath: selectedSourcePath,
        kind: "billfish",
        fallbackDirectory: path.dirname(path.resolve(selectedSourcePath)),
      });
      const sourceRootPath = runtime.rememberExternalSource(materialized);
      return sourceRootPath
        ? {
            type: "library.inspect-billfish",
            sourceRootPath,
            ...(materialized.sourceDisplayName === undefined
              ? {}
              : { sourceDisplayName: materialized.sourceDisplayName }),
          }
        : undefined;
    }
    case "library.inspect-eagle.cancel.request":
      await runtime.cleanupExternalSource(runtime.getPendingEagleOpenSourcePath());
      runtime.setPendingEagleOpenSourcePath(undefined);
      return undefined;
    case "library.inspect-billfish.cancel.request":
      await runtime.cleanupExternalSource(runtime.getPendingBillfishOpenSourcePath());
      runtime.setPendingBillfishOpenSourcePath(undefined);
      return undefined;
    case "library.open-eagle.request": {
      const sourceRootPath = runtime.getPendingEagleOpenSourcePath();
      if (!sourceRootPath) return undefined;
      const selectedParentPath = await selectOpenDirectory(
        runtime.createNativeDialogHost(),
        "openEagleLibraryDestination",
        process.env.WORLDLINEBOX_E2E_OPEN_EAGLE_PARENT,
        { createDirectory: true },
      );
      return selectedParentPath
        ? {
            type: "library.open-eagle",
            sourceRootPath,
            selectedParentPath,
            displayName: request.displayName,
          }
        : undefined;
    }
    case "library.open-billfish.request": {
      const sourceRootPath = runtime.getPendingBillfishOpenSourcePath();
      if (!sourceRootPath) return undefined;
      const selectedParentPath = await selectOpenDirectory(
        runtime.createNativeDialogHost(),
        "openEagleLibraryDestination",
        process.env.WORLDLINEBOX_E2E_OPEN_BILLFISH_PARENT,
        { createDirectory: true },
      );
      return selectedParentPath
        ? {
            type: "library.open-billfish",
            sourceRootPath,
            selectedParentPath,
            displayName: request.displayName,
          }
        : undefined;
    }
    case "library.close.request":
      return { type: "library.close", libraryId: request.libraryId };
    case "library.rename.request":
      return { type: "library.rename", libraryId: request.libraryId, displayName: request.displayName };
    case "library.delete-from-disk.request":
      return { type: "library.delete-from-disk", libraryId: request.libraryId };
    case "library.list.request":
      return { type: "library.list" };
    case "history.status.request":
      return { type: "history.status", libraryId: request.libraryId };
    case "history.undo.request":
      return {
        type: "history.undo",
        libraryId: request.libraryId,
        expectedHistoryEntryId: request.expectedHistoryEntryId,
      };
    case "history.redo.request":
      return {
        type: "history.redo",
        libraryId: request.libraryId,
        expectedHistoryEntryId: request.expectedHistoryEntryId,
      };
    case "library.list-recent.request":
    case "library.open-recent.request":
    case "library.forget-recent.request":
      // Both are handled directly in handleLibraryRequest: the list comes from
      // the Main-owned recent libraries store, and open-recent validates store
      // membership before building the same library.open command used here.
      // forget-recent only mutates the Main store (WorldlineBox-ucx).
      return undefined;
    case "library.open-cancel.request":
      // Main-only request; handled before Worker dispatch.
      return undefined;
    case "library.choose-path.request":
    case "library.choose-create-location.request":
      // Main-only request (native picker); handled before Worker dispatch.
      return undefined;
    default:
      return undefined;
  }
}
