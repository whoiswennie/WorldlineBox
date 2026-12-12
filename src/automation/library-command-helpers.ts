import type {
  GitignorePreview,
  IgnoredPath,
  LinkedFolderSummary,
} from '../shared/asset-types';

export type RedactedLinkedFolderSummary = Omit<LinkedFolderSummary, 'absoluteRootPath'>;

const POSIX_KNOWN_ROOT_PREFIX_RE =
  /^\/(?:Users|home|root|var|tmp|private|Volumes|mnt|media|opt|etc|srv|usr|nix|run|proc|sys)(?:\/|$)/u;
const WINDOWS_DRIVE_PATH_RE = /^[A-Za-z]:[\\/]/u;
const UNC_PATH_RE = /^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+/u;
const FILE_URI_RE = /^file:\/\//iu;

/**
 * Returns true when `value` looks like an OS absolute filesystem path, UNC share,
 * or `file://` URI that must not cross into guest/MCP automation results.
 */
export function looksLikeHostAbsolutePath(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  return (
    trimmed.startsWith('/') ||
    WINDOWS_DRIVE_PATH_RE.test(trimmed) ||
    UNC_PATH_RE.test(trimmed) ||
    FILE_URI_RE.test(trimmed)
  );
}

/**
 * Extracts only the non-empty leaf segment from any POSIX, Windows, UNC, or `file://` path.
 * Never returns a drive root, share root, or directory prefix.
 */
export function redactHostPathToBasename(rawPath: string): string {
  const withoutScheme = rawPath.trim().replace(/^file:\/\/+/iu, '');
  const normalized = withoutScheme.replace(/\\/gu, '/').replace(/\/+$/gu, '');
  const segments = normalized
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0 && segment !== '.' && segment !== '..' && !/^[A-Za-z]:$/u.test(segment));
  return segments.at(-1) ?? 'redacted';
}

/**
 * Scrubs URL userinfo credentials and embedded host filesystem paths from
 * untrusted diagnostic strings (e.g. SQLite recovery failure messages).
 */
export function redactEmbeddedHostPaths(text: string): string {
  return text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/giu, '$1[REDACTED]@')
    .replace(/file:\/\/[^\s"'<>)]+/giu, (match) => `[REDACTED_PATH]/${redactHostPathToBasename(match)}`)
    .replace(/[A-Za-z]:[\\/][^\s"'<>:;,)]+/gu, (match) => `[REDACTED_PATH]/${redactHostPathToBasename(match)}`)
    .replace(/\\\\[^\s"'<>:;,)]+/gu, (match) => `[REDACTED_PATH]/${redactHostPathToBasename(match)}`)
    .replace(
      /\/(?:Users|home|root|var|tmp|private|Volumes|mnt|media|opt|etc|srv|usr|nix|run)(?:\/[^\s"'<>:;,)]+)+/gu,
      (match) => `[REDACTED_PATH]/${redactHostPathToBasename(match)}`,
    );
}

/**
 * Strips `absoluteRootPath` from a `LinkedFolderSummary` (fixing `BUG-03`) and
 * sanitizes `displayName` if it was set to an absolute host path.
 */
export function redactLinkedFolderSummary(
  folder: LinkedFolderSummary,
): RedactedLinkedFolderSummary {
  const { absoluteRootPath: _omittedRootPath, ...rest } = folder;
  void _omittedRootPath;
  const safeDisplayName = looksLikeHostAbsolutePath(rest.displayName)
    ? redactHostPathToBasename(rest.displayName)
    : rest.displayName;
  return {
    ...rest,
    displayName: safeDisplayName,
  };
}

export function redactIgnoredPathEntry(entry: IgnoredPath): IgnoredPath {
  return {
    ...entry,
    relativePath: looksLikeHostAbsolutePath(entry.relativePath)
      ? redactHostPathToBasename(entry.relativePath)
      : entry.relativePath,
    displayName: looksLikeHostAbsolutePath(entry.displayName)
      ? redactHostPathToBasename(entry.displayName)
      : entry.displayName,
  };
}

export function redactGitignorePreview(preview: GitignorePreview): GitignorePreview {
  return {
    ...preview,
    rows: preview.rows.map((row) => ({
      ...row,
      relativePath: looksLikeHostAbsolutePath(row.relativePath)
        ? redactHostPathToBasename(row.relativePath)
        : row.relativePath,
      displayName: looksLikeHostAbsolutePath(row.displayName)
        ? redactHostPathToBasename(row.displayName)
        : row.displayName,
    })),
  };
}

/**
 * Computes a strictly relative POSIX subpath for `candidatePath` inside `baseDir`.
 * Falls back to the leaf basename so host parent directories never leak.
 */
export function relativeSubpathInsideBase(baseDir: string, candidatePath: string): string {
  const splitSegments = (raw: string): { segments: string[]; ci: boolean } => {
    const trimmed = raw.trim();
    const ci = WINDOWS_DRIVE_PATH_RE.test(trimmed) || UNC_PATH_RE.test(trimmed);
    const stripped = UNC_PATH_RE.test(trimmed)
      ? trimmed.replace(/\\/gu, '/').replace(/^\/\/[^/]+\/[^/]+/u, '')
      : WINDOWS_DRIVE_PATH_RE.test(trimmed)
        ? trimmed.slice(2).replace(/\\/gu, '/')
        : trimmed.replace(/\\/gu, '/');
    return {
      segments: stripped.split('/').filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..'),
      ci,
    };
  };
  const base = splitSegments(baseDir);
  const cand = splitSegments(candidatePath);
  const ci = base.ci || cand.ci;
  const prefixMatches =
    cand.segments.length > base.segments.length &&
    base.segments.every((seg, idx) =>
      ci
        ? cand.segments[idx]?.toLowerCase() === seg.toLowerCase()
        : cand.segments[idx] === seg,
    );
  if (prefixMatches) {
    const rel = cand.segments.slice(base.segments.length).join('/');
    if (rel.length > 0) return rel;
  }
  return redactHostPathToBasename(candidatePath);
}

/**
 * Maps `createImageSequence` to `expandImageSequences` when `expandImageSequences`
 * is omitted (`createImageSequence === false` -> `expandImageSequences: true`,
 * `createImageSequence === true` -> `expandImageSequences: false`).
 */
export function resolveImportExpandImageSequences(input: {
  expandImageSequences?: boolean;
  createImageSequence?: boolean;
}): boolean | undefined {
  if (input.expandImageSequences !== undefined) return input.expandImageSequences;
  if (input.createImageSequence !== undefined) return !input.createImageSequence;
  return undefined;
}

export function sanitizeRemoteDirectoryLabel(raw: string | undefined | null): string | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) return null;
  const trimmed = raw.trim();
  if (
    POSIX_KNOWN_ROOT_PREFIX_RE.test(trimmed) ||
    WINDOWS_DRIVE_PATH_RE.test(trimmed) ||
    UNC_PATH_RE.test(trimmed) ||
    /^[a-z][a-z0-9+.-]*:\/\//iu.test(trimmed)
  ) {
    return redactHostPathToBasename(trimmed);
  }
  return trimmed.replace(/^\/+|\/+$/gu, '') || redactHostPathToBasename(trimmed);
}

export function sanitizeRelativeConflictPath(rawPath: string): string {
  if (looksLikeHostAbsolutePath(rawPath)) {
    return redactHostPathToBasename(rawPath);
  }
  const normalized = rawPath
    .replace(/\\/gu, '/')
    .split('/')
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
    .join('/');
  return normalized.length > 0 ? normalized : redactHostPathToBasename(rawPath);
}
