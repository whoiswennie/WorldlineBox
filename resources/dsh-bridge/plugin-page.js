import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';

// The Web plugin page edits live settings for these cards. In particular, disabling
// the ui-cua loader entry would remove the switch itself from the workbench.
const auxiliarySections = ['auxiliary-model', 'auxiliary-model-session-title', 'auxiliary-model-translation',
  'auxiliary-model-timeline-report', 'auxiliary-model-auto-review'];
const cards = [
  ['auxiliary-model', '辅助模型', '共享模型与标题、翻译、时间线报告、自动审查的独立模型选择', auxiliarySections],
  ['subagent', '子智能体', '递归层级、数量和模型选择', ['subagent', 'subagent-model-selection-settings']],
  ['web', '网页搜索与获取', '搜索与网页获取的提供方', ['web', 'web-deepseek-api', 'web-search-deepseek']],
  ['agent-loop', 'Agent 循环', '并行工具调用数量', ['agent-loop']],
  ['shell', '终端', '命令超时和输出上限', ['pwsh-sandbox', 'bash-sandbox']],
  ['ui-cua', '自动电脑操作', 'Computer Use，授权后操作应用窗口', ['ui-cua']],
];
const protectedPackages = new Set(['@worldlinebox/dsh-bridge', '@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']);
const clean = value => typeof value === 'string' ? value.replace(/\p{Cc}/gu, ' ')
  .replace(/(https?:\/\/)[^/@\s]+@/gi, '$1[redacted]@').replace(/(https?:\/\/[^\s?]+)\?\S+/gi, '$1')
  .replace(/\b(?:Bearer\s+|sk-|ghp_)[\w.-]+/gi, '[redacted]').slice(0, 360) : undefined;
const localized = value => clean(typeof value === 'string' ? value : value?.zh ?? value?.['zh-CN'] ?? value?.en);
const sensitive = /password|passphrase|secret|credential|api.?key|authorization|cookie|token$|private.?key|^__|^constructor$|^prototype$/i;

function page(items, input) {
  const offset = input.offset ?? 0, limit = input.limit ?? 10;
  const rows = items.slice(offset, offset + limit);
  return { total: items.length, items: rows, nextOffset: offset + rows.length < items.length ? offset + rows.length : null };
}

function bundleSummary(bundle) {
  const { name, installed, enabled, optional, official, availability, version, installTarget, removable, update } = bundle;
  return { kind: 'bundle', target: name, title: localized(bundle.meta?.title) ?? name,
    description: localized(bundle.meta?.description) ?? clean(bundle.description), installed, enabled, optional,
    official, availability, version, removable, update, installTarget, readOnlyReason: bundle.readOnlyReason,
    error: clean(bundle.error?.message ?? bundle.error) };
}

function inventory(settings, bundles) {
  const forms = settings?.describe({ redactSecrets: true }) ?? [];
  const lookup = new Map(forms.map(row => [row.ns, row]));
  const entries = [];
  for (const [target, title, description, names] of cards) {
    const sections = names.filter(name => lookup.has(name));
    if (!sections.length) continue;
    entries.push({ summary: { kind: 'builtin', target, title, description,
      enabled: target === 'ui-cua' ? lookup.get(target).value.enabled : undefined }, sections });
  }
  for (const bundle of bundles) {
    if (!(bundle.optional || bundle.installed || bundle.installTarget)) continue;
    if (protectedPackages.has(bundle.name)) {
      entries.push({ summary: { ...bundleSummary(bundle), readOnlyReason: 'required-by-host' }, sections: [] });
      continue;
    }
    const sections = bundle.enabled ? bundle.rows.filter(row => row.entryId && lookup.has(row.rowId)).map(row => row.rowId) : [];
    entries.push({ summary: bundleSummary(bundle), sections, bundle });
  }
  return { entries, lookup };
}

// Only expose fields on the selected card. Omit secret fields entirely, including
// their defaults. Only project lists with a known, non-secret element schema.
function fieldsFor(row) {
  const { refs, uid } = row.schema;
  const fields = {};
  for (const [key, ref] of Object.entries(refs?.[uid]?.dict ?? {})) {
    const field = refs[ref], meta = field?.meta ?? {};
    if (sensitive.test(key) || meta.secret || meta.role === 'secret' || row.secrets?.some(secret => secret.path[0] === key)) continue;
    const raw = row.value[key];
    if (auxiliarySections.includes(row.ns) && key === 'model') {
      const choices = row.ns === 'auxiliary-model' ? ['automatic'] : ['primary', 'auxiliary'];
      fields[key] = { type: 'model', choices, value: typeof raw === 'string' ? clean(raw) :
        raw && { provider: clean(raw.provider), model: clean(raw.model) } };
      continue;
    }
    if (row.ns === 'subagent-model-selection-settings' && key === 'allowedModels' && Array.isArray(raw)) {
      fields[key] = { type: 'models', value: raw.slice(0, 64).map(({ provider, model }) => ({ provider: clean(provider), model: clean(model) })), total: raw.length };
      continue;
    }
    if (field?.type === 'array' && refs[field.inner]?.type === 'string' && !refs[field.inner].meta?.secret
        && refs[field.inner].meta?.role !== 'secret' && Array.isArray(raw) && raw.every(item => typeof item === 'string')) {
      fields[key] = { type: 'strings', value: raw.slice(0, 64).map(clean), total: raw.length };
      continue;
    }
    if (!['boolean','string','number'].includes(field?.type)) continue;
    fields[key] = { type: field.type, min: meta.min, max: meta.max, step: meta.step,
      ...(typeof raw === 'string' && raw !== clean(raw) && { abbreviated: true }),
      value: typeof raw === 'string' ? clean(raw) : typeof raw === 'boolean' || typeof raw === 'number' ? raw : undefined };
  }
  return fields;
}

function modelRoute(value) {
  return value && typeof value === 'object' && Object.keys(value).length === 2
    && [value.provider, value.model].every(part => typeof part === 'string' && part.trim() && part.length <= 220 && clean(part) === part);
}

function details(entry, lookup) {
  return { ...entry.summary, sections: entry.sections.map(ns => {
    const row = lookup.get(ns);
    return { ns, revision: row.revision, fields: fieldsFor(row) };
  }), rows: entry.bundle?.rows.slice(0, 32).map(({ rowId, moduleName }) => ({ rowId, moduleName })) };
}

function sharingConflict(change) {
  return change.application === 'failed' && change.stage === 'install' && change.changed === false
    && !change.pendingBuilds?.length && !change.approvedBuilds?.length && !change.packageResult?.unmet
    && (!change.packageResult?.kind || ['permission', 'unknown'].includes(change.packageResult.kind))
    && /\bEBUSY\b|ERROR_SHARING_VIOLATION|being used by another process|另一个程序正在使用|\b(?:EPERM|EACCES)\b[^\n]*(?:rename|unlink|rmdir)/i.test(change.packageResult?.output ?? '');
}

function outcome(change) {
  const { application, changed, restartReason, stage, bundle, version, pendingBuilds } = change;
  const problem = sharingConflict(change) ? 'file-busy' : change.packageResult?.unmet ?? change.packageResult?.kind ?? change.error?.code;
  const guidance = {
    'file-busy': '文件仍被占用。用 instance.diagnose 查目标的终端、工作台和任务，解除占用后重新预检。不要强杀进程。',
    'build-blocked': '待用户核对 pendingBuilds 后才能授权具体依赖，不要批量放行脚本。',
    'network': '检查网络和下载源，核对同一来源后重新预检。',
    'permission': '检查目标目录访问权限和占用，不要提权或更改系统权限。',
    'integrity': '包完整性检查失败。保留原实例，核对来源与版本，不得跳过校验。',
    'disk-full': '可用空间不足。请先确认磁盘空间。',
    'unexpected-package': '包名或版本与预期不符，重新 inspect。',
    'not-bundle': '不是可安装的 DSH 插件包，请核对来源。',
  }[problem];
  return { application, changed, restartReason, stage, bundle, version, pendingBuilds,
    problem, reason: clean(change.error?.message),
    next: application === 'failed' && guidance || { 'restart-required': '已保存，需重启目标实例后复查。', overridden: '已保存，但更高优先级的配置覆盖了本次变更。',
      cancelled: '已取消，请复查目标实例。', failed: '操作失败，先检查来源、版本兼容性、网络或待批准的构建脚本。' }[application] };
}

async function install(manager, input, entry, signal, retry = true) {
  const spec = entry?.bundle?.installTarget?.spec ?? input.spec;
  if (!spec || (input.spec && spec !== input.spec)) throw Error('请使用目标实例提供的 installTarget 或准确的包来源。');
  if (entry?.bundle && !entry.bundle.installTarget) throw Error('该插件已随实例提供或已安装，请使用 toggle。');
  const check = await manager.inspect(spec, {}, signal);
  if (check.status !== 'accepted') return { status: 'refused', problem: check.problem, reason: clean(check.reason) };
  const name = check.name ?? entry?.summary.target, version = check.version ?? entry?.bundle?.installTarget?.version;
  if (input.action === 'inspect') return { status: check.status, kind: check.kind, name, version,
    bundle: check.bundle, description: clean(check.description), host: check.host, spec };
  if (check.bundle === false || (name && name !== input.target) || (version && version !== input.version)
    || (entry?.bundle?.installTarget && entry.bundle.installTarget.version !== input.version)) {
    throw Error('包名、版本或 DSH 插件声明与预检不符，请重新 inspect。');
  }
  const requestId = randomUUID();
  const cancel = () => { void manager.cancelInstall(requestId).catch(() => undefined); };
  signal.throwIfAborted();
  signal.addEventListener('abort', cancel, { once: true });
  let change;
  try {
    change = await manager.installBundle(spec, { requestId, saveExact: true, enabled: input.enabled ?? true,
      expected: { name: input.target, version: input.version }, approvedBuilds: input.approvedBuilds });
  } finally { signal.removeEventListener('abort', cancel); }
  // Retry only a settled, unchanged install. Never replay an update, approved
  // build, partial activation or a request whose outcome is unknown.
  if (retry && !input.approvedBuilds?.length && sharingConflict(change)) {
    await wait(700, undefined, { signal });
    const now = (await manager.listBundles({ names: [input.target] })).find(item => item.name === input.target);
    if (!now?.installed && !now?.enabled)
      return { ...await install(manager, input, entry, signal, false), retriedAfterFileLock: true };
  }
  return outcome(change);
}

async function connectors(ctx, input, signal) {
  const service = ctx.get('connectors');
  const servers = async () => {
    if (!service?.watchServers) return { servers: [] };
    for await (const snapshot of service.watchServers(signal)) {
      if (!snapshot.available) break;
      return snapshot;
    }
    return { servers: [] };
  };
  let list = await servers();
  if (input.action === 'connector') {
    if (input.revision !== list.revision || !list.servers.some(row => row.id === input.target)) throw Error('连接器已变化，请重新查询。');
    await service.setServerEnabled(input.target, input.enabled, list.revision);
    list = await servers();
    const current = list.servers.find(row => row.id === input.target);
    return { target: input.target, state: current?.state, revision: list.revision,
      application: current?.state === (input.enabled ? 'on' : 'off') ? 'applied' : 'failed' };
  }
  const query = input.query?.toLowerCase() ?? '';
  const rows = list.servers.map(({ id, name, state, inherited }) =>
    ({ kind: 'connector', target: id, name, state, inherited }));
  const accounts = ctx.get('connectorAccounts');
  if (accounts?.watch) {
    for await (const snapshot of accounts.watch(signal)) {
      for (const account of snapshot.accounts) rows.push({ kind: 'account', name: localized(account.copy.title),
        bundle: account.packageName, state: localized(account.display.status) });
      break;
    }
  }
  return { revision: list.revision, ...page(rows.filter(row => [row.target, row.name, row.bundle].some(text => text?.toLowerCase().includes(query))), input) };
}

export async function managePluginPage(ctx, input, signal) {
  if (input.action === 'connector' || input.action === 'list' && input.kind === 'connector') return connectors(ctx, input, signal);
  const manager = ctx.get('pluginManager'), settings = ctx.get('settings');
  if (!manager) throw Error('此实例未提供原生插件管理器。');
  const { entries, lookup } = inventory(settings, await manager.listBundles());
  signal.throwIfAborted();
  if (input.action === 'list') {
    const query = input.query?.trim().toLowerCase() ?? '';
    return page(entries.map(row => row.summary).filter(row => (!input.kind || row.kind === input.kind)
      && [row.target, row.title, row.description].some(text => text?.toLowerCase().includes(query))), input);
  }
  if (input.action !== 'detail' && protectedPackages.has(input.target)) throw Error('不能通过伙伴工具修改运行基础或世界线盒子桥接器。');
  const entry = entries.find(row => row.summary.target === input.target);
  if (input.action === 'inspect') return install(manager, input, entry, signal);
  if (input.action === 'install') {
    const change = await install(manager, input, entry, signal);
    if (change.status === 'refused') return change;
    return verifyBundle(manager, input, change);
  }
  if (!entry) throw Error('未找到插件，请先在同一实例中 list 并使用精确 target。');
  if (input.action === 'detail') return details(entry, lookup);
  if (input.action === 'configure' || (input.action === 'toggle' && !entry.bundle)) {
    const toggle = input.action === 'toggle';
    if (toggle && input.target !== 'ui-cua') throw Error('此内置插件没有总开关，请用 detail 查看可配置字段。');
    const ns = toggle ? input.target : input.ns;
    if (!entry.sections.includes(ns)) throw Error('该配置不属于此插件。');
    const row = lookup.get(ns), fields = fieldsFor(row);
    const patch = toggle ? { enabled: input.enabled } : input.changes;
    for (const [key, value] of Object.entries(patch)) {
      const type = fields[key]?.type;
      const valid = type === 'model' ? fields[key].choices.includes(value) || modelRoute(value)
        : Array.isArray(value) ? type === 'models' && value.every(modelRoute)
        || type === 'strings' && value.every(item => typeof item === 'string') : type === typeof value;
      if (!Object.hasOwn(fields, key) || !valid) throw Error('字段不可编辑或类型不符，请先读取 detail。');
    }
    await settings.update(ns, patch, toggle ? row.revision : input.revision);
    const saved = settings.describe({ redactSecrets: true }).find(item => item.ns === ns);
    const applied = saved && Object.entries(patch).every(([key, value]) => isDeepStrictEqual(saved.value[key], value));
    return { application: applied ? 'applied' : 'overridden', target: input.target, ns, revision: saved?.revision,
      fields: saved && fieldsFor(saved) };
  }
  if (!entry.bundle) throw Error('此操作仅适用于插件包。');
  if (input.action === 'versions') {
    const list = await manager.listVersions(input.target, {}, signal);
    if (list.status === 'refused') return { status: list.status, problem: list.problem, reason: clean(list.reason) };
    return { installed: list.installed, ...page(list.versions.map(({ version, tags, bundle, deprecated, incompatible }) =>
      ({ version, tags, bundle, deprecated: clean(deprecated), incompatible: !!incompatible })), input) };
  }
  let change;
  if (input.action === 'toggle') change = outcome(await manager.setBundleEnabled(input.target, input.enabled));
  else if (input.action === 'remove') {
    if (!entry.bundle.removable) throw Error('此插件随运行时提供或不可移除。');
    change = outcome(await manager.removeBundle(input.target));
  } else if (input.action === 'update') {
    const update = await manager.updateBundle(input.target, input.version, { requestId: randomUUID(), spec: input.spec, approvedBuilds: input.approvedBuilds });
    change = { ...outcome(update.result), restore: update.restore && outcome(update.restore) };
  } else throw Error('未知插件操作。');
  return verifyBundle(manager, input, change);
}

async function verifyBundle(manager, input, change) {
  const { target, action, version } = input;
  const current = (await manager.listBundles({ names: [target] })).find(item => item.name === target);
  const verified = action === 'remove' ? !current?.installed : action === 'toggle' ? current?.enabled === input.enabled
    : !!current?.installed && current.version === version && (action === 'update' || current.enabled === (input.enabled ?? true));
  return { ...change, target, verified, current: current ? bundleSummary(current) : null };
}
