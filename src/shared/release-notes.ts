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
    version: "0.1.13",
    date: "2026-12-09",
    summary: { zhCN: "伙伴日记加载、手机连接与附件传输", en: "Companion journal loading, phone connections and file transfers" },
    features: [
      { title: { zhCN: "手机连接和远程入口默认随应用启动，可在设置中随时开关。", en: "Phone connections and remote access start with the app by default. Manage them in Settings." } },
      { title: { zhCN: "已配对的手机可在局域网通过 HTTPS 双向传输附件，上传支持更大的续传分段。", en: "Paired phones can upload and download files over local HTTPS, with larger resumable upload chunks." } },
    ],
    fixes: [
      { title: { zhCN: "重新打开日记时复用已读目录或正在进行的读取，已有日记的首页可直接从本地数据库打开。", en: "Reopening the journal reuses cached pages and pending reads. The first page of an existing journal can load directly from local storage." } },
      { title: { zhCN: "电脑通过可用的 IPv4 网卡发布手机连接服务，网卡变化后会重新发布。", en: "The desktop advertises phone connections on available IPv4 interfaces and updates the advertisement when interfaces change." } },
    ],
  },
  {
    version: "0.1.12",
    date: "2026-12-08",
    summary: { zhCN: "伙伴陪伴手记、观察资料工作台与资源库整理", en: "Companion diaries, observation workspace, and library organization" },
    features: [
      { title: { zhCN: "伙伴可在闲时结合角色设定和 VCP 记忆撰写时段手记与一日回顾。", en: "Companions use their persona and VCP memories to write interval diaries and daily reviews during idle time." } },
      { title: { zhCN: "在记忆工作台查看截图、回放短录像、校正带时间戳的转写，并管理用于学习的资料。", en: "Inspect screenshots, replay clips, correct timestamped transcripts, and manage learning materials in the memory workspace." } },
      { title: { zhCN: "可查找重复素材，在资源库之间传送素材，并从浏览器保存音频。", en: "Find duplicate assets, transfer assets between libraries, and save audio from the browser." } },
    ],
    fixes: [
      { title: { zhCN: "Ctrl 按住说话只投递给正在视频会面或桌宠通话的伙伴，未识别到语音的提示会自动消失。", en: "Ctrl push-to-talk targets the companion in the active video call or desktop pet session. No-speech notices dismiss automatically." } },
    ],
  },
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
