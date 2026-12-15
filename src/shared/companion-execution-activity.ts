import type { BotExecutionStep } from './companion-bot';
import { botToolActivityArgs, botToolActivityDescription, cleanBotActivityText as clean } from './companion-bot-execution';
import { botExecutionToolLabel, botReplyProgressLabel } from './companion-bot-progress';

type Locale = 'zh-CN' | 'en';
const pluginActions: Record<string, [string, string]> = {
  list: ['浏览插件列表', 'List plugins'], detail: ['查看插件详情', 'View plugin details'], inspect: ['检查插件来源', 'Inspect plugin source'],
  versions: ['查询插件版本', 'Check plugin versions'], install: ['安装插件', 'Install plugin'], update: ['更新插件', 'Update plugin'],
  remove: ['卸载插件', 'Uninstall plugin'], configure: ['修改插件配置', 'Configure plugin'],
};
const launcherActions: Record<string, [string, string]> = {
  'list.instances': ['查看 DSH 实例', 'List DSH instances'], 'list.versions': ['查询 DSH 版本', 'Check DSH versions'],
  'list.runtimes': ['查看已安装版本', 'List installed runtimes'], 'runtime.install': ['安装 DSH 运行时', 'Install DSH runtime'],
  'runtime.verify': ['校验运行文件', 'Verify runtime files'], 'instance.create': ['创建实例', 'Create instance'],
  'instance.upgrade-official': ['升级 DSH 实例', 'Upgrade DSH instance'], 'instance.diagnose': ['诊断实例占用', 'Inspect instance usage'],
  'instance.repair-plugins': ['修复插件环境', 'Repair plugins'], 'instance.open': ['打开工作台', 'Open workbench'],
  'instance.start': ['启动实例', 'Start instance'], 'instance.stop': ['停止实例', 'Stop instance'],
  'instance.login': ['打开 DeepSeek 登录', 'Open DeepSeek sign-in'], 'instance.login-status': ['检查登录状态', 'Check sign-in status'],
  'operation.status': ['检查操作进度', 'Check operation progress'], 'instance.logs': ['查看实例日志', 'Read instance logs'],
};
const friendlyNames: Record<string, [string, string]> = { 'ui-cua': ['自动电脑操作', 'Computer Use'] };

// A successful bridge call can still report a blocked or failed DSH action.
// Keep arbitrary result payloads out of the compact status.
const outcomes: Record<string, [string, string]> = {
  'awaiting-user': ['等待用户授权', 'Awaiting authorization'], 'credential-stored': ['已保存登录凭据', 'Credentials stored'],
  'signed-out': ['尚未登录', 'Signed out'], manual: ['请在工作台登录', 'Sign in from the workbench'],
  'waiting-browser': ['等待浏览器授权', 'Awaiting browser authorization'], expired: ['授权已过期', 'Authorization expired'],
  failed: ['执行失败', 'Failed'], blocked: ['被占用', 'Blocked'], cancelled: ['已取消', 'Cancelled'],
  refused: ['未获准', 'Refused'], running: ['处理中', 'In progress'], applied: ['已生效', 'Applied'],
  overridden: ['已被覆盖', 'Overridden'], 'restart-required': ['需重启', 'Restart needed'],
  unverified: ['未通过验证', 'Unverified'], accepted: ['通过检查', 'Accepted'], installed: ['已安装', 'Installed'],
};
export function dshStepOutcome(step: BotExecutionStep) {
  if (!step.output || !step.toolName || !/(?:^|_)dsh_(?:plugins_read|plugins_edit|launcher)$/.test(step.toolName)) return;
  try {
    const receipt = JSON.parse(step.output);
    const result = receipt?.result ?? receipt, data = result?.data ?? result;
    const state = receipt?.ok === false ? 'failed' : data?.verified === false ? 'unverified' : data?.application ?? data?.status;
    if (typeof state !== 'string' || !Object.hasOwn(outcomes, state)) return;
    return { labels: outcomes[state]!, failed: ['failed', 'blocked', 'refused', 'unverified'].includes(state),
      done: ['applied', 'installed', 'accepted', 'credential-stored'].includes(state), running: state === 'running' };
  } catch { return; }
}
const browserLabels: Record<string, [string, string]> = { observe: ['查看页面', 'Inspect page'], read: ['读取网页', 'Read page'], click: ['点击网页元素', 'Click page element'], fill: ['填写网页内容', 'Fill page field'], navigate: ['打开网页', 'Navigate page'], scroll: ['滚动网页', 'Scroll page'], screenshot: ['截取网页', 'Capture page'], tabs: ['查看标签页', 'List tabs'], key: ['发送按键', 'Press key'] };
/** Same native argument descriptions as DSH, rendered as text, not HTML.
 * Do not surface commands/credentials when an action has no safe description. */
export function botExecutionActivity(step: BotExecutionStep, locale: Locale): { title: string; detail: string } {
  const zh = locale === 'zh-CN', language = zh ? 0 : 1;
  if (step.type === 'reasoning') {
    const paragraph = step.text?.split(/\r?\n\s*\r?\n/u).findLast(value => value.trim()) ?? '';
    return { title: zh ? '思考' : 'Thinking', detail: clean(paragraph.split(/\r?\n/u)[0]?.replaceAll('**', '')) };
  }
  if (!['tool_call', 'tool_result'].includes(step.type)) return { title: step.summary || (zh ? '处理进展' : 'Progress'), detail: '' };
  const args = botToolActivityArgs(step);
  let title = step.toolName ? botReplyProgressLabel('running', { phase: 'using-tool', toolName: step.toolName }, locale)
    : zh ? '调用工具' : 'Tool call';
  let detail = botToolActivityDescription(args);
  if (step.toolName?.endsWith('dsh_plugins_read') || step.toolName?.endsWith('dsh_plugins_edit')) {
    const action = clean(args.action), target = clean(args.target);
    title = pluginActions[action]?.[language] ?? title;
    if (action === 'toggle') title = args.enabled ? zh ? '启用插件' : 'Enable plugin' : zh ? '停用插件' : 'Disable plugin';
    if (action === 'connector') title = args.enabled ? zh ? '启用连接器' : 'Enable connector' : zh ? '停用连接器' : 'Disable connector';
    detail = [friendlyNames[target]?.[language] ?? target, clean(args.version)].filter(Boolean).join(' · ') || clean(args.query) || detail;
    return { title, detail };
  }
  if (step.toolName?.endsWith('dsh_launcher')) {
    const action = args.type === 'list' ? 'list.' + clean(args.view || 'instances') : clean(args.type);
    const label = launcherActions[action]?.[language];
    return { title: label || title, detail: [!label && action, clean(args.name), clean(args.version)].filter(Boolean).join(' · ') || detail };
  }
  if (step.toolName === 'browser') {
    const action = clean(args.action); title = browserLabels[action]?.[language] ?? (zh ? '操作内置浏览器' : 'Use built-in browser');
    if (!detail && action === 'fill') detail = `${zh ? '输入' : 'Enter'} ${typeof args.text === 'string' ? args.text.length : typeof args.value === 'string' ? args.value.length : 0} ${zh ? '个字符' : 'characters'}`;
    detail ||= clean(args.selector) || clean(args.query);
  }
  if (step.toolName === 'asset_manager') { title = zh ? '操作资产管理器' : 'Use asset manager'; detail ||= clean(args.name) || clean(args.query) || clean(args.action); }
  detail ||= clean(args.path) || clean(args.file_path) || clean(args.query);
  if (!detail && typeof args.url === 'string') { try { const url = new URL(args.url); detail = url.origin + url.pathname; } catch { /* Invalid source URL is shown only in expanded input. */ } }
  if (!detail && step.summary && !/^(开始调用工具|工具执行完成|工具执行失败)$/u.test(step.summary)) detail = clean(step.summary);
  if (!detail && !botExecutionToolLabel(step.toolName, locale)) detail = clean(step.toolName);
  return { title, detail };
}
