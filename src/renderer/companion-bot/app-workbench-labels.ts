import type { BotAppStep } from '../../shared/companion-app-workbench';
import type { BotAppId } from '../../shared/companion-apps';

export function appName(app: BotAppId, zh: boolean) {
  return (zh ? { music: '网易云音乐', video: '哔哩哔哩', browser: '浏览器', 'asset-manager': '资产库', box: '世界线盒子' }
    : { music: 'NetEase Music', video: 'Bilibili', browser: 'Browser', 'asset-manager': 'Assets', box: 'WorldlineBox' })[app];
}
export function stepSubject(step: BotAppStep) {
  if (['play','share','status','song_details'].includes(step.action) && step.items?.length === 1)
    return step.items[0]?.title;
  return step.subject;
}

const actions: Record<string, string> = {
  search: '搜索', open: '打开网页', navigate: '前往网页', tabs: '查看标签页', observe: '查看页面', read: '读取内容',
  click: '点击', hover: '悬停', fill: '填写表单', select: '选择', scroll: '滚动页面', wait: '等待页面', screenshot: '截图',
  key: '按键', focus: '聚焦页面', bookmarks: '查看书签', bookmark: '收藏网页', remove_bookmark: '移除书签',
  restore: '恢复', history: '浏览记录', downloads: '下载列表', download: '管理下载', find: '页内查找', zoom: '缩放',
  back: '后退', forward: '前进', close: '关闭标签页', reload: '重新加载', inspect: '查看详情', page: '页面操作',
  creators: '搜索 UP 主', uploads: '查看投稿', sections: '浏览分区', section: '查看分区', ranking: '查看排行榜',
  play: '播放', share: '分享', tracks: '查找歌单曲目', artist_tracks: '查看歌手作品', album_tracks: '查看专辑曲目',
  song_details: '查看歌曲详情', playlists: '查看歌单', pause: '暂停', resume: '继续', stop: '停止',
  previous: '上一首', next: '下一首', seek: '调整进度', volume: '调整音量', mode: '播放模式', lyrics: '歌词',
  status: '查看状态', play_queue: '播放队列', select_playlist: '切换歌单', refresh: '刷新', startup: '启动播放设置',
  save_playlist: '收藏歌单', create_playlist: '创建歌单', edit_playlist: '编辑歌单', add_tracks: '加入歌单',
  remove_tracks: '移出歌单', move_track: '调整顺序', remove_playlist: '移除歌单',
  tools: '查找资产工具', describe: '查看工具说明', library_list_open: '已打开的库', library_list_recent: '最近访问',
  asset_list: '浏览资产', asset_search: '搜索资产', asset_metadata_get: '资产详情', asset_semantic_search: '语义搜索',
  desktop_state_get: '当前工作区', desktop_selection_get: '查看选区', folder_list: '浏览文件夹', tag_list: '查看标签',
  list: '查看列表', create: '创建', update: '更新', delete: '删除', send: '发送', record: '录制', state: '查看状态',
  save: '保存', settings: '设置', toggle: '切换启用状态', reflection: '反思日程', travel: '移动', act: '行动',
  'network.inspect': '检查连接', 'network.patch': '更新配置', 'network.proxy.toggle': '切换代理',
  'network.test': '测试连接', 'network.pixiv.test': '测试站点', 'network.diagnostics.clear': '清除诊断',
  asset_find_similar: '查找相似资产', asset_metadata_update: '更新资产资料', asset_batch_update: '批量更新',
  collection_list: '浏览合集', script_run: '运行脚本', library_create: '创建资产库', file_import: '导入文件',
  screen: '查看屏幕', editor: '打开编辑器', query: '查询', dispatch: '分派', propose: '提出建议',
};
const boxTools: Record<string, string> = {
  dsh_launcher: '启动器', dsh_plugins_read: '查看插件', dsh_plugins_edit: '管理插件', global_network: '全局网络',
  box_appearance: '界面外观', box_capture: '截图与录屏', companion_desktop_capture: '桌面采集',
  companion_schedule: '伙伴日程', companion_directory: '伙伴通讯录', companion_view: '查看资料',
  companion_manage: '管理伙伴', companion_configure: '伙伴设置', companion_group: '群聊',
  agent_conversations: '会话记录', chat_read_message: '读取消息', chat_retract_message: '撤回消息',
  chat_list_stickers: '表情库', chat_manage_stickers: '管理表情', chat_send_sticker: '发送表情',
  companion_contact: '联系伙伴', companion_reply_user: '回复消息', message_peer: '转交消息',
  music_global_player:'全局播放器', companion_wait: '等待回复', companion_work: '合作任务', world: '伙伴世界',
};
export function boxModule(tool: string, zh: boolean) {
  const title = zh && boxTools[tool] || tool.replace(/[._]/g, ' ');
  const icon = tool === 'music_global_player' ? 'music' : tool === 'companion_schedule' ? 'calendar' : tool === 'world' || tool === 'global_network' ? 'world'
    : tool === 'box_appearance' ? 'sparkles' : tool.includes('capture') ? 'screen' : tool.startsWith('dsh_') ? 'apps'
    : tool.includes('sticker') ? 'smile' : tool.startsWith('companion_') ? 'users' : 'chat';
  return { title, icon } as const;
}
export function actionLabel(step: BotAppStep, zh: boolean) {
  const human = (value: string) => value.replace(/[._]/g, ' ');
  const action = zh ? actions[step.action] ?? human(step.action) : human(step.action);
  if (step.app === 'box') {
    if (zh && step.tool === 'world' && step.action === 'observe') return '查看伙伴世界';
    const tool = boxModule(step.tool,zh).title;
    return step.tool === step.action ? tool : tool + ' · ' + action;
  }
  return step.tool === 'music_global_player' ? (zh ? '全局播放器 · ' : 'Global player · ') + action : action;
}
export function stepStatus(step: BotAppStep, zh: boolean) {
  return (zh ? { running: '进行中', done: '已完成', failed: '未完成', cancelled: '已停止' }
    : { running: 'In progress', done: 'Completed', failed: 'Failed', cancelled: 'Stopped' })[step.status];
}
export function problemLabel(step: BotAppStep, zh: boolean) {
  if (!step.problem) return;
  return (zh ? { access: '平台要求登录、验证或相应的访问权限。可在「应用 → 平台账号」管理。', network: '网络连接失败或超时。',
    playback: '已分享，播放器未能启动。', unavailable: '这次操作未能完成，请检查应用状态。' }
    : { access: 'The platform requires verification or access. See Apps → Platform accounts.', network: 'Connection failed or timed out.',
      playback: 'Shared, but playback could not start.', unavailable: 'This operation failed. Check the app status.' })[step.problem];
}
export function playerTime(seconds: number) {
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}
