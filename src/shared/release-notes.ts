export interface ReleaseNotesText {
  readonly zhCN: string;
  readonly en: string;
}

export interface ReleaseNotesItem {
  readonly title: ReleaseNotesText;
  readonly detail?: ReleaseNotesText;
}

export interface ReleaseNotesEntry {
  readonly version: string;
  readonly date: string;
  readonly summary: ReleaseNotesText;
  readonly features: readonly ReleaseNotesItem[];
  readonly fixes: readonly ReleaseNotesItem[];
}

/**
 * Offline changelog bundled with WorldlineBox so users can inspect what changed after
 * upgrading and revisit past versions anytime without network access.
 *
 * Keep ONLY the latest 4 releases here (prune older entries on each release).
 */
export const OFFLINE_RELEASE_NOTES: readonly ReleaseNotesEntry[] = [
  {
    version: "0.1.11",
    date: "2026-12-02",
    summary: { zhCN: "在线素材、资源库 AI 设置与离线更新日志", en: "Online assets, library AI settings, and offline release notes" },
    features: [
      { title: { zhCN: "可将网页和视频链接保存到资源库，并在应用内查看。", en: "Save webpage and video links to your library and open them in the app." } },
      { title: { zhCN: "每个资源库可单独选择 AI 模型和配置分析规则。", en: "Choose an AI model and configure analysis rules for each library." } },
      { title: { zhCN: "从主菜单离线查看最近版本的更新日志。", en: "Read recent release notes offline from the main menu." } },
    ],
    fixes: [],
  },
  {
    version: "0.1.10",
    date: "2026-11-27",
    summary: { zhCN: "桌宠原生 VCP 记忆", en: "Native VCP companion memory" },
    features: [
      { title: { zhCN: "桌宠可通过原生 VCP 记忆存储和检索长期记忆。", en: "Companions can store and recall long-term memories through native VCP memory." } },
    ],
    fixes: [],
  },
  {
    version: "0.1.9",
    date: "2026-11-25",
    summary: { zhCN: "手机近场配对与独立桌面采集", en: "Nearby phone pairing and independent desktop capture" },
    features: [
      { title: { zhCN: "支持在附近设备上配对手机并访问桌宠。", en: "Pair a nearby phone to access your companions." } },
      { title: { zhCN: "桌面采集可独立启动。", en: "Start desktop capture independently." } },
    ],
    fixes: [],
  },
  {
    version: "0.1.7",
    date: "2026-11-24",
    summary: { zhCN: "离线 Kaguya 视频主题与附件编辑", en: "Offline Kaguya video theme and attachment editor" },
    features: [
      { title: { zhCN: "内置离线 Kaguya 视频主题，可编辑聊天附件。", en: "Use the bundled Kaguya video theme offline and edit chat attachments." } },
    ],
    fixes: [],
  },
];

export function listOfflineReleaseNotes(): readonly ReleaseNotesEntry[] {
  return OFFLINE_RELEASE_NOTES;
}

export function findReleaseNotesForVersion(
  version: string,
): ReleaseNotesEntry | undefined {
  const clean = version.trim().replace(/^v/i, "");
  return OFFLINE_RELEASE_NOTES.find((entry) => entry.version === clean);
}

export function resolveInitialReleaseNotesVersion(
  appVersion: string,
  entries: readonly ReleaseNotesEntry[] = OFFLINE_RELEASE_NOTES,
): string {
  const clean = appVersion.trim().replace(/^v/i, "");
  const exact = entries.find((entry) => entry.version === clean);
  if (exact) return exact.version;
  return entries[0]?.version ?? clean;
}
