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
  {
    version: "0.1.16",
    date: "2026-12-13",
    summary: { zhCN: "伙伴的日常经历、社会关系与多窗口资产管理", en: "Companion timelines, relationships and multiple asset windows" },
    features: [
      { title: { zhCN: "在通讯录中给伙伴分组、管理群聊。点铃铛可直接前往待回答的问题和待审阅的建议。", en: "Organize contacts and group chats in the address book. Use the bell to jump to open questions and pending reviews." } },
      { title: { zhCN: "日常经历按时间汇集聊天、日程和桌面陪伴记录，可查看手记、回顾与梦境的整理进度。角色卡新增社会关系和成长回顾。", en: "Daily experiences bring chats, schedules and desktop activity together. Track notes, reviews and dreams, and explore relationships and growth in character cards." } },
      { title: { zhCN: "悬浮球可独立开启，无需拨打视频通话。内置 DSH 升级至 0.3.0-rc.1。", en: "Open the floating ball independently of video calls. The bundled DSH runtime is now 0.3.0-rc.1." } },
      { title: { zhCN: "资源库支持独立窗口、非图像素材自定义封面和 3D 模型材质调整。", en: "Open separate library windows, set covers for non-image assets and adjust 3D model materials." } },
    ],
    fixes: [
      { title: { zhCN: "修复部分手记写入后在日记目录中看不到的问题。重新启动应用后会检查尚未整理的经历。", en: "Fixed missing journal entries after saving notes. The app checks for pending experiences after restart." } },
    ],
  },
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
