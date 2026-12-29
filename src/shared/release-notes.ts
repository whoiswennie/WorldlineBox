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
    version: "0.1.20",
    date: "2026-12-29",
    summary: { zhCN: "伙伴记忆追溯、来源对照与大图浏览", en: "Memory tracing, source comparisons and large image viewing" },
    features: [
      { title: { zhCN: "直接问伙伴一件事的来龙去脉。点消息下方的「查看记忆」，可以核对每次检索的线索、返回片段和工具反馈，也能对照当时记录与现在补查的结果。", en: "Ask how an event unfolded. Open View memory under a message to see search terms, excerpts and tool results, and compare them with a new trace." } },
      { title: { zhCN: "在「本轮记忆」关闭本轮长期记忆或限定日期。通过记忆工作台的「语义校准」选择实际标签，对比效果再发布。", en: "Turn off long-term memory or limit dates for one turn. Choose real tags in Calibration and compare results before publishing." } },
      { title: { zhCN: "悬浮球增加环形快捷操作，字幕随语音逐行显示。内置 DSH 已更新至 0.4.0-rc.1。", en: "The floating companion has a radial menu and synchronized captions. The bundled DSH runtime is now 0.4.0-rc.1." } },
      { title: { zhCN: "可以在新标签页中查看资产，播放 JPEG 中的实况视频，更流畅地缩放和平移大图。", en: "Open assets in new tabs, play motion clips embedded in JPEGs and pan or zoom large images more smoothly." } },
    ],
    fixes: [
      { title: { zhCN: "修复伙伴聊天底栏浮层被遮挡和部分记忆回执未显示的问题。改进 WebDAV 重试和资源库索引恢复。", en: "Fixed clipped composer popovers and missing memory results. Improved WebDAV retries and library index recovery." } },
    ],
  },
  {
    version: "0.1.19",
    date: "2026-12-18",
    summary: { zhCN: "主题扩展、伙伴管理和录屏转写", en: "Theme extensions, companion controls and recording transcripts" },
    features: [
      { title: { zhCN: "可搜索、导入和导出主题。伙伴名称旁增加设备标签，角色卡支持更换头像和调整取景。", en: "Search, import and export themes. Device labels identify companions. Edit and crop avatars in character cards." } },
      { title: { zhCN: "录屏最长两小时，可在本地转写，导出 TXT 和 SRT 文件。", en: "Record up to two hours and transcribe locally to TXT and SRT." } },
    ],
    fixes: [
      { title: { zhCN: "修复浏览器标签选择面板遮挡和重启后伙伴语音静音设置未保留的问题。", en: "Fixed browser tab picker overlap and preserved mute settings on restart." } },
    ],
  },
  {
    version: "0.1.18",
    date: "2026-12-17",
    summary: { zhCN: "伙伴网关与跨设备协作", en: "Companion gateway and device collaboration" },
    features: [
      { title: { zhCN: "通过伙伴网关给可信的外部 AI 配置访问权限，或在设备连接中用邀请码配对电脑，互传消息和文件。", en: "Grant trusted AI clients access through the companion gateway or pair computers to exchange messages and files." } },
      { title: { zhCN: "伙伴可以管理浏览器标签、收藏和下载，帮助搜索音乐和整理歌单。", en: "Companions can manage tabs, bookmarks and downloads, find music and organize playlists." } },
    ],
    fixes: [],
  },
  {
    version: "0.1.17",
    date: "2026-12-15",
    summary: { zhCN: "伙伴管理 DSH 实例、账号登录与聊天进展", en: "DSH instance management, sign-in and chat updates" },
    features: [
      { title: { zhCN: "在聊天的「应用」里开启「盒子」，可让伙伴管理启动器、插件、消息和群聊，调整网络与外观，或截图和录屏。伙伴也能一次申请多个应用。", en: "Enable Box in Apps for the launcher, plugins, messaging, groups, network, appearance and screen capture. Companions can request multiple apps at once." } },
      { title: { zhCN: "新建或编辑伙伴时可指定工作区，选择每次询问、自动审批或完全访问。审批记录在聊天中居中显示，点开可查看详情。", en: "Choose a workspace and approval mode when creating or editing a companion. Select a compact approval entry in chat to see the details." } },
      { title: { zhCN: "伙伴执行任务时，发送的补充消息默认引导当前话题中的任务，无需再点「引导」。", en: "Follow-up messages automatically steer the active task in the same topic." } },
      { title: { zhCN: "内置 DeepSeek Harness 升级至 0.3.0-rc.2，支持自动电脑操作。可请伙伴在独立实例中打开 DeepSeek 登录，或按需管理插件。", en: "Bundled DeepSeek Harness 0.3.0-rc.2 supports computer use. Ask a companion to open DeepSeek sign-in or manage plugins in a separate instance." } },
      { title: { zhCN: "聊天按时间展示进展、补充、追问和授权结果。可展开执行记录，搜索操作或查看异常。", en: "Chat shows updates, follow-ups, questions and permissions in order. Open the activity history to search actions or review errors." } },
    ],
    fixes: [
      { title: { zhCN: "修复伙伴重复请求安装已拒绝的插件，以及模型服务返回 522 后任务直接中断的问题。", en: "Prevented repeat prompts for denied plugin installs and added bounded retries for HTTP 522 model errors." } },
    ],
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
