import type { ExternalLibrarySourceKind } from "../shared/library-api";
import { EXTERNAL_LIBRARY_PACK_EXTENSIONS, type ExternalLibraryKind } from "./external-library-archive";
import { selectOpenDirectory, selectOpenFile, selectOpenLibrarySource, type NativeDialogHost } from "./native-dialogs";

export function selectExternalLibrarySource(
  host: NativeDialogHost,
  operation: "open" | "import",
  kind: ExternalLibraryKind,
  sourceKind?: ExternalLibrarySourceKind,
): Promise<string | undefined> {
  const name = kind === "eagle" ? "Eagle" : "Billfish";
  const folderDialog = `${operation}${name}Library` as const;
  const e2ePath = process.env[`WORLDLINEBOX_E2E_${operation.toUpperCase()}_${kind.toUpperCase()}_LIBRARY`];
  const extensions = EXTERNAL_LIBRARY_PACK_EXTENSIONS[kind];
  if (sourceKind === "library") return selectOpenDirectory(host, folderDialog, e2ePath);
  if (!sourceKind && kind === "eagle") {
    return selectOpenLibrarySource(host, folderDialog, e2ePath, extensions);
  }
  return selectOpenFile(
    host,
    sourceKind === "pack" ? `${operation}${name}Pack` : folderDialog,
    e2ePath,
    [{ name: `${name} Pack`, extensions }],
  );
}
