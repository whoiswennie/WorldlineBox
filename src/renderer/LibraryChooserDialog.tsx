import { useState, type ReactNode } from "react";

import type { ExternalLibrarySourceKind } from "../shared/library-api";
import { Icon } from "./Icons";
import { iconActionAttrs } from "./icon-action-attrs";
import type { RecentLibraryMenuEntry } from "./LibrarySwitcher";
import { RecentLibraryList } from "./RecentLibraryList";
import { useT } from "./i18n";
import { DialogShell } from "./ui/patterns";
import { cx } from "./ui/primitives/cx";

export type ImportLibraryChooserExternalKind = "open" | "import";
type SelectExternalLibrary = (sourceKind: ExternalLibrarySourceKind) => void;

export interface ImportLibraryChooserDialogProps {
  open: boolean;
  onImportFolder: () => void;
  onImportZip: () => void;
  /** Convert an Eagle library into a new WorldlineBox library (open, not merge). */
  onOpenEagle?: SelectExternalLibrary;
  /** Merge an Eagle library into the currently open WorldlineBox library. */
  onImportEagle?: SelectExternalLibrary;
  onOpenBillfish?: SelectExternalLibrary;
  onImportBillfish?: SelectExternalLibrary;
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
            recentLibraries={recentLibraries}
          />
        ) : null}
      </DialogShell>
    </div>
  );
}

/**
 * 「导入资源库」chooser: folder / ZIP, plus a collapsed third-party path.
 * No-library start converts and opens; an already-open library merges.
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
  if (!open) return null;

  const importExternal = externalKind === "import";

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
            onEagle={importExternal ? onImportEagle : onOpenEagle}
            onBillfish={importExternal ? onImportBillfish : onOpenBillfish}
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
