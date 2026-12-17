import { useEffect, useState } from 'react';
import type { CompanionGatewayApi, GatewayRequest, GatewayState } from '../shared/companion-gateway';
import { useLocale } from './i18n';
import { Icon } from './Icons';
import { SettingsCard, SettingsDisclosure } from './ui/patterns';
import { Select, Switch } from './ui/primitives';
import './companion-gateway.css';

function bridge() {
  return (window as Window & { worldlinebox?: { companionGateway?: CompanionGatewayApi } }).worldlinebox?.companionGateway;
}

export function CompanionGatewaySettings({ api = bridge() }: { api?: CompanionGatewayApi }) {
  const zh = useLocale().locale === 'zh-CN';
  const [state, setState] = useState<GatewayState>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [port, setPort] = useState('');
  const [selected, setSelected] = useState('');
  const [revoking, setRevoking] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string }>();
  const endpoint = state?.endpoints.includes(selected) ? selected : state?.endpoints[0];
  const remote = endpoint?.startsWith('https:');

  useEffect(() => {
    if (!api) return;
    let active = true;
    const refresh = () => void api.request({ type: 'state' }).then(result => {
      if (!active) return;
      if (result.state) setState(result.state);
      else setError('failed');
    }).catch(() => { if (active) setError('failed'); });
    refresh();
    const timer = window.setInterval(refresh, 4000);
    return () => { active = false; window.clearInterval(timer); };
  }, [api]);

  async function request(input: GatewayRequest) {
    if (!api || busy) return;
    setBusy(true); setNotice(''); setError('');
    try {
      const result = await api.request(input);
      if (result.state) setState(result.state);
      if (result.error) { setError(result.error); return; }
      if (result.cancelled) return;
      if (input.type === 'configure') {
        setPort('');
        if (input.lan !== state?.lan) setSelected(input.lan ? result.state?.endpoints[1] ?? '' : '');
      }
      if (input.type === 'revoke') setRevoking('');
      if (input.type === 'rename') setEditing(undefined);
      if (input.type === 'export') setNotice(zh ? '已导出 CLI，文件不含凭据。' : 'CLI exported without credentials.');
      if (input.type === 'copy' || input.type === 'generate') setNotice(zh
        ? '已复制到剪贴板。配置包含访问令牌，请只交给可信应用。'
        : 'Copied. This includes an access token. Only share with trusted apps.');
    } catch { setError('failed'); }
    finally { setBusy(false); }
  }

  const configure = (patch: Partial<Pick<GatewayState, 'enabled' | 'lan' | 'port'>>) => {
    if (state) void request({ type: 'configure', enabled: state.enabled, lan: state.lan, port: state.port, ...patch });
  };
  const title = zh ? '启用伙伴网关' : 'Enable companion gateway';
  const lan = zh ? '允许局域网连接' : 'Allow LAN connections';
  const failure = !api ? 'failed' : error || state?.error;
  const unavailable = busy || state?.error === 'storage';
  return <>
    <SettingsCard className="gateway-settings">
      <div className="app-settings-toggle-row">
        <span className="app-settings-row-copy">
          <strong>{title}</strong>
          <span>{zh ? '让其他 AI 通过 MCP 连接这台电脑，直接与已启用的伙伴私聊。开启后随 WorldlineBox 启动。'
            : 'Let other AI apps connect to this computer over MCP and chat with enabled companions. Starts with WorldlineBox when enabled.'}</span>
        </span>
        <Switch aria-label={title} checked={!!state?.enabled} disabled={!state || unavailable}
          onCheckedChange={enabled => configure({ enabled })} />
      </div>
      <div className="app-settings-card-divider" />
      <div className="app-settings-toggle-row">
        <span className="app-settings-row-copy">
          <strong>{lan}</strong>
          <span>{zh ? '通过 HTTPS 连接，在同一网络中广播网关地址。仅在可信网络中开启。'
            : 'Use HTTPS and announce the gateway on the local network. Enable only on trusted networks.'}</span>
        </span>
        <Switch aria-label={lan} checked={!!state?.lan} disabled={unavailable || !state?.enabled}
          onCheckedChange={value => configure({ lan: value })} />
      </div>
      <div className="app-settings-card-divider" />
      <div className="app-settings-action-row gateway-line">
        <div className="app-settings-row-copy">
          <strong className="gateway-status" data-on={!!state?.running}>
            {state?.running ? zh ? '运行中' : 'Running' : zh ? '已停止' : 'Stopped'}
          </strong>
          <span>{state?.running && state.lan
            ? state.discovery === 'published' ? (zh ? '局域网可发现' : 'Discoverable on LAN')
              : state.discovery === 'publishing' ? (zh ? '正在发布地址…' : 'Announcing…')
              : (zh ? '自动发现不可用，请检查网卡或直接使用地址。' : 'Discovery unavailable. Check your adapter or connect by address.')
            : (zh ? '仅本机 · HTTP / MCP' : 'Local only · HTTP / MCP')}</span>
        </div>
        {endpoint && <code>{endpoint}/mcp</code>}
      </div>
      <div className="app-settings-card-divider" />
      <SettingsDisclosure title={zh ? '端口设置' : 'Port settings'} hint={zh ? '更改端口后需要重新复制配置。' : 'Copy the configuration again after changing ports.'}>
        <div className="app-settings-action-row gateway-line">
          <label className="app-settings-row-copy" htmlFor="gateway-port">
            <strong>{zh ? '本机端口' : 'Local port'}</strong>
            <span>{zh ? '局域网使用下一个端口。' : 'LAN uses the next port.'}</span>
          </label>
          <input className="settings-number-input" id="gateway-port" type="number" min={1024} max={65534}
            value={port || state?.port || ''} onChange={e => setPort(e.target.value)} />
          <button type="button" className="secondary-button" disabled={unavailable || !Number.isInteger(+port) || +port < 1024 || +port > 65534}
            onClick={() => configure({ port: Number(port) })}>{zh ? '应用' : 'Apply'}</button>
        </div>
      </SettingsDisclosure>
      {failure && <p role="alert" className="settings-error-message">{failure === 'port'
        ? (zh ? '端口已被占用，请更换端口。' : 'Port in use. Choose another port.')
        : failure === 'listen' ? (zh ? '监听失败，请更换端口或重新开启。' : 'Could not listen. Change the port or enable again.')
        : (zh ? '操作失败，请检查系统安全存储和应用日志。' : 'Operation failed. Check secure storage and the application log.')}</p>}
    </SettingsCard>
    <SettingsCard className="gateway-settings" title={zh ? '分享 MCP 配置' : 'Share MCP configuration'}
      description={zh ? '将 JSON 粘贴到可信软件的 MCP 设置。持有令牌的应用能查看已启用伙伴的私聊历史、续聊、开关会话应用，并能回答和审批它发起的任务。伙伴可能消耗模型额度并操作电脑。'
        : 'Paste the JSON into a trusted app’s MCP settings. Token holders can read enabled companions’ chat history, resume topics, switch chat apps, and answer or approve requests on their own tasks. Companions can spend credits and operate your computer.'}>
      <div className="app-settings-action-row gateway-line">
        <div className="app-settings-row-copy">
          <strong>{remote ? zh ? '其他电脑 · 局域网' : 'Other computer · LAN' : zh ? '本机应用' : 'On this computer'}</strong>
          <span>{remote
            ? zh ? '选择对方可访问的地址。对方需支持 stdio 并安装 Node.js 22+，配置已包含 HTTPS 连接和证书校验。'
              : 'Select a reachable address. The recipient needs stdio and Node.js 22+. The configuration includes HTTPS and certificate verification.'
            : zh ? '适用于支持 Streamable HTTP 的本机软件。分享给其他电脑时，请开启局域网连接并选择 HTTPS 地址。'
              : 'For local apps with Streamable HTTP. To share with another computer, enable LAN and choose an HTTPS address.'}</span>
        </div>
        {endpoint && state?.lan && <Select aria-label={zh ? '分享地址' : 'Address to share'} value={endpoint}
          onValueChange={value => { setSelected(value); setNotice(''); }} wrapperClassName="gateway-endpoints"
          options={state.endpoints.map(value => ({ value, label: value }))} />}
      </div>
      <div className="gateway-line gateway-generate">
        <button type="button" className="primary-button" disabled={unavailable || !endpoint}
          onClick={() => endpoint && void request({ type: 'generate', endpoint })}>
          <Icon name="copy" size={15} />{zh ? '生成并复制 MCP JSON' : 'Generate and copy MCP JSON'}
        </button>
        <span>{zh ? '每份配置使用独立令牌，长期有效，无需刷新。' : 'Each configuration gets a permanent token. No refresh needed.'}</span>
      </div>
      {notice && <p role="status" className="settings-success-message">{notice}</p>}
    </SettingsCard>
    <SettingsCard className="gateway-settings" title={zh ? '令牌管理' : 'Manage tokens'}
      description={zh ? '可备注使用方，方便日后辨认。删除令牌后，所有使用这枚令牌的配置立即失效。'
        : 'Label each token to identify its recipient. Deleting it immediately revokes every copy of that token.'}>
      {!state?.clients.length && <span className="gateway-empty">{zh ? '暂未生成令牌' : 'No tokens issued yet'}</span>}
      {state?.clients.map(client => <div className="gateway-line gateway-client" key={client.id}>
        <div className="app-settings-row-copy">
          <strong>{client.name}</strong>
          <span>{zh ? '创建于 ' : 'Created '}{new Date(client.createdAt).toLocaleString(zh ? 'zh-CN' : 'en')}</span>
          <span>{client.lastUsedAt ? (zh ? '最近使用 ' : 'Last used ') + new Date(client.lastUsedAt).toLocaleString(zh ? 'zh-CN' : 'en')
            : zh ? '尚未使用' : 'Never used'}</span>
        </div>
        {editing?.id === client.id ? <form className="gateway-line" onSubmit={event => {
          event.preventDefault();
          if (editing.name.trim()) void request({ type: 'rename', ...editing });
        }}>
          <input aria-label={zh ? '令牌备注' : 'Token label'} maxLength={60} value={editing.name}
            onChange={event => setEditing({ id: client.id, name: event.target.value })} />
          <button type="submit" className="primary-button" disabled={busy || !editing.name.trim()}>{zh ? '保存' : 'Save'}</button>
          <button type="button" className="secondary-button" onClick={() => setEditing(undefined)}>{zh ? '取消' : 'Cancel'}</button>
        </form> : revoking === client.id ? <>
          <button type="button" className="secondary-button" onClick={() => setRevoking('')}>{zh ? '取消' : 'Cancel'}</button>
          <button type="button" className="secondary-button" disabled={busy}
            onClick={() => void request({ type: 'revoke', id: client.id })}>{zh ? '确认删除令牌' : 'Confirm deletion'}</button>
        </> : <>
          <button type="button" className="secondary-button" disabled={busy}
            onClick={() => { setRevoking(''); setEditing({ id: client.id, name: client.name }); }}>{zh ? '备注' : 'Edit label'}</button>
          <button type="button" className="secondary-button" disabled={busy || !endpoint}
            onClick={() => endpoint && void request({ type: 'copy', id: client.id, endpoint, format: 'mcp' })}>{zh ? '重新复制 JSON' : 'Copy JSON again'}</button>
          <button type="button" className="secondary-button" disabled={busy || !endpoint}
            onClick={() => endpoint && void request({ type: 'copy', id: client.id, endpoint, format: 'connection' })}>{zh ? '复制 API 凭据' : 'Copy API credentials'}</button>
          <button type="button" className="secondary-button" disabled={busy}
            onClick={() => { setEditing(undefined); setRevoking(client.id); }}>{zh ? '删除令牌' : 'Delete token'}</button>
        </>}
      </div>)}
      <div className="app-settings-card-divider" />
      <SettingsDisclosure title={zh ? '其他接入方式' : 'Other ways to connect'} hint="HTTP API · CLI">
        <div className="app-settings-action-row gateway-line">
          <div className="app-settings-row-copy">
            <span>{zh ? '将 API 凭据保存到环境变量 WLB_CONNECTION。使用 Node.js 22 或更高版本运行'
              : 'Save the API credentials in WLB_CONNECTION. Run with Node.js 22 or later'}</span>
            <code>node wlb-companions.mjs list</code>
          </div>
          <button type="button" className="secondary-button" disabled={busy} onClick={() => void request({ type: 'export' })}>
            {zh ? '导出 CLI' : 'Export CLI'}
          </button>
        </div>
      </SettingsDisclosure>
    </SettingsCard>
  </>;
}
