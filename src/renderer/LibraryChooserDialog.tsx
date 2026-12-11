import { useState, type ReactNode } from "react";

import type { ExternalLibrarySourceKind } from "../shared/library-api";
import { Icon } from "./Icons";
import { iconActionAttrs } from "./icon-action-attrs";
import type { RecentLibraryMenuEntry } from "./LibrarySwitcher";
import { RecentLibraryList } from "./RecentLibraryList";
import { useT } from "./i18n";
import { DialogShell } from "./ui/patterns";
import { Switch } from "./ui/primitives";
import { cx } from "./ui/primitives/cx";

export type ImportLibraryChooserExternalKind = "open" | "import";
type SelectExternalLibrary = (sourceKind: ExternalLibrarySourceKind) => void;
type ImportExternalLibrary = (sourceKind: ExternalLibrarySourceKind, options: { placeInSourceSubfolder: boolean }) => void;

export interface ImportLibraryChooserDialogProps {
  open: boolean;
  onImportFolder: () => void;
  onImportZip: () => void;
  /** Convert an Eagle library into a new WorldlineBox library (open, not merge). */
  onOpenEagle?: SelectExternalLibrary;
  /** Merge an Eagle library into the currently open WorldlineBox library. */
  onImportEagle?: ImportExternalLibrary;
  onOpenBillfish?: SelectExternalLibrary;
  onImportBillfish?: ImportExternalLibrary;
  /**
   * No-library start uses `"open"` (convert and switch). A library already
   * open uses `"import"` (merge into the current library).
   */
  externalKind?: ImportLibraryChooserExternalKind;
  onCancel: () => void;
}

export interface OpenLibraryChooserDialogProps {
  open: boolean;
  onOpenWorldlineBox: () => void;
  /** Pull a library from a configured WebDAV server. */
  onOpenSyncLibrary?: () => void;
  onOpenEagle?: SelectExternalLibrary;
  onOpenBillfish?: SelectExternalLibrary;
  recentLibraries?: readonly RecentLibraryMenuEntry[];
  onOpenRecent?: (path: string) => void;
  onForgetRecent?: (path: string) => void;
  onRelinkRecent?: (path: string) => void;
  busy?: boolean;
  onCancel: () => void;
}

function ExternalLibraryDisclosure({
  expanded,
  label,
  operation,
  onEagle,
  onBillfish,
  onToggle,
}: {
  expanded: boolean;
  label: string;
  operation: ImportLibraryChooserExternalKind;
  onEagle?: SelectExternalLibrary;
  onBillfish?: SelectExternalLibrary;
  onToggle: () => void;
}): ReactNode {
  const t = useT();
  const formats = [
    { name: "Eagle", select: onEagle },
    { name: "Billfish", select: onBillfish },
  ] as const;
  return (
    <>
      <button
        aria-expanded={expanded}
        className="secondary-button import-chooser-disclosure"
        onClick={onToggle}
        type="button"
      >
        <span>{label}</span>
        <span
          aria-hidden="true"
          className={cx(
            "app-settings-disclosure-chevron",
            expanded && "is-open",
          )}
        >
          <Icon name="chevron" size={16} />
        </span>
      </button>
      {expanded && formats.flatMap(({ name, select }) =>
        (["Library", "Pack"] as const).map((kind) => (
          <button
            className="secondary-button"
            disabled={!select}
            key={`${name}${kind}`}
            onClick={() => select?.(kind === "Library" ? "library" : "pack")}
            type="button"
          >
            <Icon name={kind === "Library" ? "folder" : "archive"} size={15} />
            {t(`shell.${operation}${name}${kind}Ellipsis`)}
          </button>
        )),
      )}
    </>
  );
}

function useChooserExpanded(open: boolean): {
  expanded: boolean;
  toggle: () => void;
} {
  const [expanded, setExpanded] = useState(false);
  const [lastOpen, setLastOpen] = useState(open);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (!open) setExpanded(false);
  }
  return {
    expanded,
    toggle: () => setExpanded((current) => !current),
  };
}

/**
 * Menu 「打开资源库」chooser (WorldlineBox-pte2 / WorldlineBox-7zp0): existing WorldlineBox
 * library, synced library, plus a collapsed third-party open path.
 */
export function OpenLibraryChooserDialog({
  open,
  onOpenWorldlineBox,
  onOpenSyncLibrary,
  onOpenEagle,
  onOpenBillfish,
  recentLibraries = [],
  onOpenRecent,
  onForgetRecent,
  onRelinkRecent,
  busy = false,
  onCancel,
}: OpenLibraryChooserDialogProps): ReactNode {
  const t = useT();
  const { expanded, toggle } = useChooserExpanded(open);
  if (!open) return null;

  return (
    <div className="dialog-backdrop" role="presentation">
      <DialogShell
        className="create-dialog library-chooser-dialog"
        dialogId="open-library-chooser"
        headerActions={
          <button
            className="dialog-close"
            onClick={onCancel}
            type="button"
            {...iconActionAttrs(t("common.cancel"))}
          >
            <Icon name="close" size={16} />
          </button>
        }
        onRequestClose={onCancel}
        style={{ padding: 0 }}
        title={t("dialog.openLibraryChooser.title")}
      >
        <p className="field-help">{t("dialog.openLibraryChooser.help")}</p>
        <div className="dialog-actions is-stacked">
          <button
            className="primary-button"
            onClick={onOpenWorldlineBox}
            type="button"
          >
            <Icon name="folder" size={15} />
            {t("dialog.openLibraryChooser.worldlinebox")}
          </button>
          {onOpenSyncLibrary ? (
            <button
              className="secondary-button"
              data-hover-tip={t("shell.openSyncLibraryHint")}
              onClick={onOpenSyncLibrary}
              type="button"
            >
              <Icon name="globe" size={15} />
              {t("shell.openSyncLibraryEllipsis")}
            </button>
          ) : null}
          <ExternalLibraryDisclosure
            expanded={expanded}
            label={t("dialog.openLibraryChooser.external")}
            operation="open"
            onEagle={onOpenEagle}
            onBillfish={onOpenBillfish}
            onToggle={toggle}
          />
          <button
            className="secondary-button"
            onClick={onCancel}
            type="button"
          >
            {t("common.cancel")}
          </button>
        </div>
        {onOpenRecent ? (
          <RecentLibraryList
            busy={busy}
            onForgetRecent={onForgetRecent}
            onOpenRecent={onOpenRecent}
            onRelinkRecent={onRelinkRecent}
            recentLibraries={recentLibraries}
          />
        ) : null}
      </DialogShell>
    </div>
  );
}

type PendingExternalMergeTarget =
  | "eagle"
  | "eaglePack"
  | "billfish"
  | "billfishPack";

/**
 * 「导入资源库」chooser: folder / ZIP, plus a collapsed third-party path.
 * When merging Eagle / Billfish into an open library, selecting a target opens
 * a clean dedicated import-options dialog instead of cramming controls inline.
 */
export function ImportLibraryChooserDialog({
  open,
  onImportFolder,
  onImportZip,
  onOpenEagle,
  onImportEagle,
  onOpenBillfish,
  onImportBillfish,
  externalKind = "open",
  onCancel,
}: ImportLibraryChooserDialogProps): ReactNode {
  const t = useT();
  const { expanded, toggle } = useChooserExpanded(open);
  const [pendingMergeTarget, setPendingMergeTarget] =
    useState<PendingExternalMergeTarget | null>(null);
  const [placeInSourceSubfolder, setPlaceInSourceSubfolder] = useState(true);
  const [lastOpen, setLastOpen] = useState(open);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (!open) {
      setPendingMergeTarget(null);
      setPlaceInSourceSubfolder(true);
    }
  }
  if (!open) return null;

  const importExternal = externalKind === "import";

  if (importExternal && pendingMergeTarget !== null) {
    const targetTitle = (() => {
      switch (pendingMergeTarget) {
        case "eagle":
          return t("shell.importEagleLibraryEllipsis").replace(/…$/, "");
        case "eaglePack":
          return t("shell.importEaglePackEllipsis").replace(/…$/, "");
        case "billfish":
          return t("shell.importBillfishLibraryEllipsis").replace(/…$/, "");
        case "billfishPack":
          return t("shell.importBillfishPackEllipsis").replace(/…$/, "");
      }
    })();

    const confirmMergeImport = () => {
      const target = pendingMergeTarget;
      const opts = { placeInSourceSubfolder };
      setPendingMergeTarget(null);
      switch (target) {
        case "eagle":
          onImportEagle?.("library", opts);
          break;
        case "eaglePack":
          onImportEagle?.("pack", opts);
          break;
        case "billfish":
          onImportBillfish?.("library", opts);
          break;
        case "billfishPack":
          onImportBillfish?.("pack", opts);
          break;
      }
    };

    return (
      <div className="dialog-backdrop" role="presentation">
        <DialogShell
          className="create-dialog external-import-settings-dialog"
          dialogId="external-library-import-settings"
          headerActions={
            <button
              className="dialog-close"
              onClick={onCancel}
              type="button"
              {...iconActionAttrs(t("common.cancel"))}
            >
              <Icon name="close" size={16} />
            </button>
          }
          onRequestClose={() => setPendingMergeTarget(null)}
          style={{ padding: 0 }}
          title={targetTitle}
        >
          <p className="dialog-body-copy">
            {t("dialog.importLibraryChooser.helpMerge")}
          </p>
          <div className="external-import-settings-card">
            <label
              className="app-settings-toggle-row"
              htmlFor="import-external-source-subfolder"
            >
              <span className="app-settings-row-copy">
                <strong>
                  {t("dialog.importLibraryChooser.placeInSourceSubfolder")}
                </strong>
                <span>
                  {t("dialog.importLibraryChooser.placeInSourceSubfolderHint")}
                </span>
              </span>
              <Switch
                aria-label={t(
                  "dialog.importLibraryChooser.placeInSourceSubfolder",
                )}
                checked={placeInSourceSubfolder}
                id="import-external-source-subfolder"
                onCheckedChange={setPlaceInSourceSubfolder}
              />
            </label>
          </div>
          <div className="dialog-actions">
            <button
              className="secondary-button"
              onClick={() => setPendingMergeTarget(null)}
              type="button"
            >
              {t("dialog.importLibraryChooser.back")}
            </button>
            <button
              className="primary-button"
              data-dialog-default-action="true"
              onClick={confirmMergeImport}
              type="button"
            >
              {t("dialog.importLibraryChooser.chooseAndImport")}
            </button>
          </div>
        </DialogShell>
      </div>
    );
  }

  return (
    <div className="dialog-backdrop" role="presentation">
      <DialogShell
        className="create-dialog library-chooser-dialog"
        dialogId="import-library-chooser"
        headerActions={
          <button
            className="dialog-close"
            onClick={onCancel}
            type="button"
            {...iconActionAttrs(t("common.cancel"))}
          >
            <Icon name="close" size={16} />
          </button>
        }
        onRequestClose={onCancel}
        style={{ padding: 0 }}
        title={t("dialog.importLibraryChooser.title")}
      >
        <p className="field-help">
          {t(
            importExternal
              ? "dialog.importLibraryChooser.helpMerge"
              : "dialog.importLibraryChooser.help",
          )}
        </p>
        <div className="dialog-actions is-stacked">
          <button
            className="primary-button"
            onClick={onImportFolder}
            type="button"
          >
            <Icon name="folder" size={15} />
            {t("dialog.importLibraryChooser.folder")}
          </button>
          <button
            className="secondary-button"
            onClick={onImportZip}
            type="button"
          >
            <Icon name="archive" size={15} />
            {t("dialog.importLibraryChooser.zip")}
          </button>
          <ExternalLibraryDisclosure
            expanded={expanded}
            label={t(
              importExternal
                ? "dialog.importLibraryChooser.externalImport"
                : "dialog.importLibraryChooser.external",
            )}
            operation={externalKind}
            onEagle={importExternal
              ? onImportEagle && ((kind) => setPendingMergeTarget(kind === "pack" ? "eaglePack" : "eagle"))
              : onOpenEagle}
            onBillfish={importExternal
              ? onImportBillfish && ((kind) => setPendingMergeTarget(kind === "pack" ? "billfishPack" : "billfish"))
              : onOpenBillfish}
            onToggle={toggle}
          />
          <button
            className="secondary-button"
            onClick={onCancel}
            type="button"
          >
            {t("common.cancel")}
          </button>
        </div>
      </DialogShell>
    </div>
  );
}
