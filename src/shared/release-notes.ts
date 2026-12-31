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
    version: "0.2.1",
    date: "2026-12-31",
    summary: { zhCN: "伙伴电脑实时预览、内置浏览器和应用同步", en: "Live desktop previews, the built-in browser and synced apps" },
    features: [
      { title: { zhCN: "从私聊右侧的实时预览打开伙伴电脑。默认窗口更大，点「全屏」可铺满盒子。工作便签默认显示最新一项、总数和状态汇总。", en: "Open the live desktop preview from the direct chat sidebar. The larger window can go full screen. Work notes show the latest item, total and status counts." } },
      { title: { zhCN: "在伙伴电脑里直接使用内置浏览器，输入、切换标签页或完成登录验证。网页视频可以在伙伴电脑里全屏播放。", en: "Type, switch tabs and sign in using the built-in browser on a companion’s desktop. Web videos can fill that desktop." } },
      { title: { zhCN: "对话播放器整合了封面、歌词和播放控制。全局播放器可以查看歌单详情、总时长和当前播放位置。", en: "The chat player brings cover art, lyrics and controls together. The global player shows playlist details, total duration and your current position." } },
      { title: { zhCN: "在伙伴电脑的「世界线盒子」中切换资源库、预览素材，或调整整个软件的主题和壁纸。", en: "Use WorldlineBox on a companion’s computer to switch libraries, preview assets and change the theme and wallpaper for the whole app." } },
    ],
    fixes: [
      { title: { zhCN: "修复聊天卡片 Dock 与当前聊天启用的应用不一致、部分图标提示空白的问题。", en: "The Dock on chat cards now follows the apps enabled in the current chat. Fixed blank icon tooltips." } },
      { title: { zhCN: "网易云音乐和哔哩哔哩会核对内置浏览器的登录状态，登录后显示官网提供的昵称和头像。", en: "NetEase Cloud Music and Bilibili check the built-in browser session and display the name and avatar provided by the site after sign-in." } },
    ],
  },
  {
    version: "0.2.0",
    date: "2026-12-31",
    summary: { zhCN: "伙伴个人电脑、工作便签与多话题协作", en: "Companion desktops, work notes and parallel topics" },
    features: [
      { title: { zhCN: "点击聊天顶栏的电脑图标，打开伙伴的个人电脑。跟着卡片里的鼠标查看操作，放大后可以接手。重开盒子会恢复最近的应用、搜索和选择。", en: "Open your companion’s desktop from the chat header. Follow the pointer on the live card or expand it to take over. Recent apps, searches and selections return when you reopen WorldlineBox." } },
      { title: { zhCN: "在「应用 → 平台账号」提前登录网易云音乐和哔哩哔哩，或继续用游客模式。开启「盒子」可让伙伴控制全局播放器和本地歌单，开启「音乐」可在对话里搜歌、点歌。", en: "Sign in to NetEase Cloud Music and Bilibili under Apps or continue as a guest. Enable Box for global playback and local playlists, and Music to find and play songs in chat." } },
      { title: { zhCN: "本机私聊的不同话题可以并行工作。开启「盒子」后，在聊天摘要中新建工作便签，查看进度、暂停或交接任务。", en: "Local direct chats can run work in parallel across topics. Enable Box to create work notes in the chat summary, track progress, pause tasks or hand them off." } },
      { title: { zhCN: "换话题后可以请伙伴查找还没写入日记的经历。回复生成时也能查看本轮记忆。内置 DSH 更新至 0.4.0-rc.2。", en: "After switching topics, ask about recent events that have yet to reach the diary. Inspect memory while a reply is in progress. Bundled DSH is now 0.4.0-rc.2." } },
      { title: { zhCN: "资产管理器支持按文件后缀排序、设置 GIF 自动播放和重建缩略图。批量文件操作和 WebDAV 同步会显示详细进度。", en: "Sort assets by file extension, set GIF autoplay and rebuild thumbnails. Batch file operations and WebDAV sync show detailed progress." } },
    ],
    fixes: [
      { title: { zhCN: "修复部分话题切换后工作进度未能正确显示的问题，改进资源库切换后的恢复。", en: "Fixed missing work progress after switching topics and improved recovery when switching libraries." } },
    ],
  },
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
