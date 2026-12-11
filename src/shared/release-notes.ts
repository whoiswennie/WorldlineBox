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
    version: "0.1.15",
    date: "2026-12-12",
    summary: { zhCN: "伙伴任务续接、个性表情和角色卡更新", en: "Task continuation, personal stickers and updated character cards" },
    features: [
      { title: { zhCN: "未完成的伙伴回复支持补充说明后继续。执行期间可打开对应的 DSH 会话。", en: "Continue an unfinished reply with optional instructions and open its DSH session while it runs." } },
      { title: { zhCN: "伙伴可管理自己的个性表情，在角色卡中可更换头像、编辑人格模板和工作区。", en: "Companions can manage personal stickers. Character cards offer avatar, persona and workspace controls." } },
    ],
    fixes: [
      { title: { zhCN: "已移除小屋世界、Godot 运行文件及每位伙伴依赖该游戏的日程。", en: "Removed Cabin World, its Godot runtime and all companion schedules that depended on the game." } },
    ],
  },
  {
    version: "0.1.14",
    date: "2026-12-11",
    summary: { zhCN: "伙伴协作、会话管理与全局网络", en: "Companion collaboration, conversation management and global network settings" },
    features: [
      { title: { zhCN: "群内按计划逐人发言，每次回复单独发布。会话头像显示等候顺序，输入框上方可查看当前队列。", en: "Group speakers follow the planned order and publish each reply individually. Conversation badges and the composer show the current queue." } },
      { title: { zhCN: "全局网络首页显示代理开关与生效地址，连接、下载来源和诊断分别管理。", en: "Global network shows the active proxy at a glance, with separate connection, download source and diagnostic views." } },
      { title: { zhCN: "伙伴可通过对话检查或调整全局代理、下载来源和网络诊断。DSH 新命令沿用生效的代理和软件包来源。", en: "Companions can inspect and change the global proxy, package sources and diagnostics in chat. New DSH commands inherit the active network settings." } },
      { title: { zhCN: "支持按会话名称筛选、归档与找回聊天，联系人右键可编辑资料。普通窗口和较窄窗口都能打开群聊摘要和成员管理。", en: "Find chats by name, archive or restore conversations, and edit contacts from their context menu. Group details and member management are available in smaller windows." } },
    ],
    fixes: [
      { title: { zhCN: "两首来电铃声改用 Opus 压缩，保留完整曲目和立体声。", en: "Both call ringtones now use Opus compression and retain their full length and stereo audio." } },
      { title: { zhCN: "安装包仅保留一份内置贴纸、伙伴记忆组件和 DSH 插件，并排除开发缓存。", en: "The installer includes one copy of the built-in stickers, companion memory resources and DSH plugins. Development caches are excluded." } },
      { title: { zhCN: "重启应用后，陪伴模式会等桌宠悬浮窗就绪再恢复桌面采集。", en: "After the app restarts, companion mode waits for the desktop pet window to be ready before resuming capture." } },
    ],
  },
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
