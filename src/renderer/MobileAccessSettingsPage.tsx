import { useEffect, useId, useState } from 'react';
import type { ComputerPeer } from '../shared/computer-link';
import type { MobileSettingsRequest, MobileSettingsResult, MobileSettingsState, WorldlineBoxMobileAccessApi } from '../shared/mobile-access';
import { Icon } from './Icons';
import { useLocale } from './i18n';
import './mobile-access-settings.css';
import { ComputerSettings, bridge, connectionLabel, useComputers } from './ComputerSettings';

function ConnectionBoard({ state, busy, retry, toggle, issue, peers }: {
  peers?: ComputerPeer[];
  state: MobileSettingsState; busy: boolean; retry: () => void; toggle: () => void; issue: string;
}) {
  const zh = useLocale().locale === 'zh-CN';
  const [copy, setCopy] = useState<'done' | 'failed'>();
  const detail = state.remoteDiagnostic;
  const stages = zh
    ? { component: '启动连接组件', address: '申请临时地址', edge: '连接远程节点', verify: '验证入口回连', session: '保持隧道连接' }
    : { component: 'Start connector', address: 'Request address', edge: 'Connect to edge', verify: 'Verify endpoint', session: 'Maintain tunnel' };
  const modes = zh
    ? { direct: '直接连接', system: '跟随系统', smart: '智能代理', global: '全局代理' }
    : { direct: 'Direct', system: 'System proxy', smart: 'Smart proxy', global: 'Global proxy' };
  const time = (value: number) => new Date(value).toLocaleTimeString(zh ? 'zh-CN' : 'en', { hour12: false });
  const history = state.remoteStatus === 'ready' ? detail?.lastRecovery : undefined;
  const starting = state.remoteStatus === 'connecting';
  const step = stages[detail?.stage ?? 'component'];
  const failed = detail?.failedStage ? stages[detail.failedStage] : step;
  const reason = history?.message || state.remoteIssue || (!starting && (state.error || (!state.running
    ? zh ? '本机设备服务未启动，请检查端口是否被占用。' : 'Device service is not running. Check for a port conflict.'
    : zh ? '未取得远程入口状态，请重试以重新检测。' : 'Endpoint status is missing. Retry to check again.')));
  const status = starting ? (zh ? '正在' + step : step + '…') : detail?.retryAt
    ? (zh ? time(detail.retryAt) + ' 自动重试' : 'Retry at ' + time(detail.retryAt))
    : detail ? (zh ? '正在恢复连接' : 'Reconnecting') : '';
  const title = history
    ? zh ? '远程入口已恢复' : 'Remote access restored'
    : reason ? (zh ? failed + '失败' : failed + ' failed') : status;
  // Connector errors may already include their stage. State it only once in
  // the compact status line, expanded details and copied diagnostics.
  const cause = reason && reason.startsWith(title) && !history
    ? reason.slice(title.length).replace(/^[。．.，,：:·\s]+/u,'')
    : reason;
  const info = history
    ? [new Date(history.failedAt).toLocaleString(), stages[history.failedStage], (zh ? '恢复于 ' : 'Restored at ') + new Date(history.recoveredAt).toLocaleString()].join(' · ')
    : [detail?.failedAt && time(detail.failedAt), detail?.policy && modes[detail.policy], reason && status]
    .filter(Boolean).join(' · ');
  useEffect(() => {
    if (!copy) return;
    const timer = setTimeout(() => setCopy(undefined), 2500);
    return () => clearTimeout(timer);
  }, [copy]);
  async function copyReport() {
    // Deliberately omit all addresses, device names, invitations and proxy URLs.
    const message = [zh ? '世界线盒子 · 本机远程入口' : 'WorldlineBox · Incoming connection', title, cause, info].filter(Boolean);
    try { await navigator.clipboard.writeText(message.join('\n')); setCopy('done'); }
    catch { setCopy('failed'); }
  }
  const copyButton = <button type="button" onClick={() => void copyReport()}>
    {copy === 'done' ? zh ? '已复制' : 'Copied' : copy === 'failed' ? zh ? '复制失败' : 'Copy failed' : zh ? '复制诊断' : 'Copy details'}
  </button>;
  const popoverId = useId();
  const on = state.remoteEnabled;
  const ready = on && state.remoteStatus === 'ready';
  const retrying = state.recoveryStatus === 'retrying';
  const discovery = state.lanReady && state.discoveryStatus === 'unavailable';
  const unavailable = on && !ready && !!reason;
  const localIssue = issue || state.error || (!state.lanReady
    ? zh ? '未检测到局域网，请检查本机网络连接。' : 'No local network detected. Check your connection.'
    : discovery ? zh ? '附近设备发现服务正在重试，仍可扫码配对。' : 'Discovery is retrying. QR pairing is available.' : '');
  const label = !on ? zh ? '未启用' : 'Off'
    : ready ? zh ? '可连接' : 'Ready'
    : starting && unavailable ? zh ? '重试中' : 'Retrying'
    : starting ? zh ? '连接中' : 'Connecting'
    : zh ? '暂不可用' : 'Unavailable';
  const summary = issue || (unavailable ? [title, cause].filter(Boolean).join(' · ') : localIssue || (on && !ready ? status
    : retrying ? zh ? '正在重试发布新地址，已连接的设备可继续使用。' : 'Retrying address updates. Connected devices can stay online.'
    : history ? title + ' · ' + time(history.recoveredAt)
    : ready ? zh ? '异地连接时，可用本机邀请码配对。' : 'Use a code from this computer to pair remotely.'
    : zh ? '同一网络内可直接配对。异地使用时，请双方开启远程连接。' : 'Pair on your LAN. Enable remote access on both devices to connect over the internet.'));
  const online = peers?.filter(peer => peer.route).length ?? 0;
  const waiting = peers?.find(peer => !peer.route && !peer.paused);
  const hint = !state.running ? '' : online
    ? zh ? `已连接 ${online} 台电脑，可双向协作。` : `${online} PC(s) connected for two-way collaboration.`
    : waiting && on
      ? zh ? '正在重连已配对电脑，可用对方新邀请码更新地址。' : 'Reconnecting. A new code from the other PC can refresh its address.'
      : unavailable ? zh ? '仍可输入另一台电脑的远程邀请码。' : 'You can still join with the other computer’s code.' : '';
  const meta = on && detail?.policy ? modes[detail.policy] : '';
  const warning = !!(unavailable || localIssue || retrying);
  const localAddress = state.lan?.hosts[0];
  const network = localAddress ? (zh ? '局域网地址 ' : 'LAN address ') + localAddress + ':' + state.lan!.port : '';
  const detailLine = [meta, unavailable && !starting && status, hint, !hint && network].filter(Boolean).join(' · ');
  return <div className="connection-board">
    <div className="connection-routes">
      <div className="connection-path">
        <Icon name="network" size={17} />
        <strong>{zh ? '局域网' : 'Local network'}</strong>
        <span data-tone={state.lanReady && !discovery ? 'online' : 'warning'}>
          {state.lanReady ? discovery ? zh ? '发现受限' : 'Limited' : zh ? '可连接' : 'Ready' : zh ? '等待网络' : 'Waiting'}
        </span>
      </div>
      <div className="connection-path">
        <Icon name="globe" size={17} />
        <strong>{zh ? '本机远程入口' : 'Incoming access'}</strong>
        <span data-tone={ready ? 'online' : !on ? 'off' : !unavailable ? 'busy' : 'warning'}>{label}</span>
        <button type="button" className="mobile-push-toggle" disabled={busy} aria-pressed={on}
          aria-label={on ? zh ? '关闭远程连接' : 'Disable remote access' : zh ? '启用远程连接' : 'Enable remote access'}
          title={on ? zh ? '关闭远程连接' : 'Disable remote access' : zh ? '启用远程连接' : 'Enable remote access'}
          onClick={toggle}><i aria-hidden="true" /></button>
      </div>
    </div>
    <div className={on && !ready ? 'connection-status remote-entry-notice' : 'connection-status'} data-warning={warning}>
      <div className="connection-report" role="status" aria-live="polite" aria-atomic="true">
        <p title={String(summary)}>{summary}</p>
        <p title={info || detailLine}>{detailLine || (zh ? '请检查网络或查看连接详情。' : 'Check the network or see connection details.')}</p>
      </div>
      <div className="connection-actions">
        {unavailable && !starting && <button type="button" disabled={busy} onClick={retry}>
          <Icon name="refresh" size={14} />{zh ? '立即重试' : 'Retry now'}
        </button>}
        {unavailable && copyButton}
        <button type="button" popoverTarget={popoverId}>{zh ? '连接详情' : 'Connection details'}<Icon name="chevron-right" size={14} /></button>
      </div>
    </div>
    <div id={popoverId} popover="auto" className="connection-details" role="dialog" aria-label={zh ? '连接详情' : 'Connection details'}>
      <div className="mobile-access-row">
        <h3>{zh ? '连接详情' : 'Connection details'}</h3>
        <button type="button" popoverTarget={popoverId} popoverTargetAction="hide" aria-label={zh ? '关闭详情' : 'Close details'}><Icon name="close" size={15}/></button>
      </div>
      {state.lan?.hosts.length ? <p>{zh ? '局域网配对地址' : 'Local pairing addresses'} · {state.lan.hosts.map(host => host + ':' + state.lan!.port).join(' / ')}</p> : null}
      {localIssue && <p>{localIssue}</p>}
      {peers?.map(peer => <div key={peer.id}>
        <strong>{peer.name} · {connectionLabel(peer, zh)}</strong>
        {peer.connectionIssue && <p>{peer.connectionIssue}</p>}
      </div>)}
      <strong>{zh ? '本机远程入口' : 'Incoming remote access'} · {label}</strong>
      {on && (history || !ready) && <div className="connection-diagnostic">
        <strong>{title}</strong>
        {cause && <p>{cause}</p>}
        {info && <p>{info}</p>}
        {hint && <p>{hint}</p>}
        {reason && copyButton}
      </div>}
      {on && ready && meta && <p>{meta}</p>}
      {retrying && <p>{zh ? '暂时无法同步新地址，正在重试。已连接的设备可以继续使用。' : 'Retrying address updates. Connected devices can stay online.'}</p>}
      {on && state.endpointMode !== 'fixed' && <p>{zh ? '远程连接跟随盒子的全局网络设置。通过 Cloudflare 建立入口，电脑将加密的临时地址发布到 Pkarr 公共网络，供已配对设备找回。' : 'Remote access follows global network settings and uses Cloudflare. Encrypted temporary addresses are published to Pkarr for paired devices.'}</p>}
    </div>
  </div>;
}

export function MobileAccessSettingsPage({ api=bridge()?.mobileAccess }: { api?: WorldlineBoxMobileAccessApi }) {
  const computers=useComputers(true);
  const pcs=computers.state?.peers.filter(p=>!p.phone);
  const zh = useLocale().locale === 'zh-CN';
  const [state, setState] = useState<MobileSettingsState>();
  const [draftName, setDraftName] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pairing, setPairing] = useState<MobileSettingsResult['pairing']>();
  const [notice, setNotice] = useState('');
  const [removeId, setRemoveId] = useState<string>();

  useEffect(() => {
    if (!api) return;
    let active = true;
    const refresh = () => { void api.request({ type: 'state' }).then(result => {
      if (active && result.state) { setState(result.state); setPairing(result.pairing); }
    }).catch(() => { if (active) setError(zh ? '无法读取连接状态。' : 'Could not read connection status.'); }); };
    refresh();
    const timer = window.setInterval(refresh, 2500);
    return () => { active = false; window.clearInterval(timer); };
  }, [api, zh]);

  async function request(input: MobileSettingsRequest) {
    if (!api) return;
    setBusy(true); setError('');
    try {
      const result = await api.request(input);
      if (!result.ok) throw new Error(result.error);
      if (result.state) setState(result.state);
      setPairing(result.pairing);
      if (input.type === 'pair.cancel') setPairing(undefined);
      if (input.type === 'device.cleanup') setNotice(zh ? `已清理 ${result.cleaned ?? 0} 条失效记录。` : `Cleared ${result.cleaned ?? 0} expired records.`);
      if (input.type === 'device.remove') setRemoveId(undefined);
    } catch (failure) {
      setError(failure instanceof Error && failure.message ? failure.message : zh ? '操作失败。' : 'The operation failed.');
    } finally { setBusy(false); }
  }

  return <div className="mobile-access-settings pc-settings">
    <section className="mobile-access-card">
      <div className="mobile-access-row">
        <div className="mobile-access-heading"><span className="mobile-access-symbol"><Icon name="link" size={22} /></span>
          <div><h3>{zh?'允许设备连接':'Allow device connections'}</h3>
          <p>{zh?'优先使用局域网。异地配对时，由远程入口就绪的一方生成邀请码。':'LAN preferred. Enable remote access on both computers. Use a code from the one with a ready endpoint.'}</p></div></div>
        <button type="button" role="switch" className="mobile-push-toggle"
          aria-label={zh ? '允许设备连接' : 'Allow device connections'} aria-checked={!!state?.enabled}
          disabled={busy || !state} onClick={() => void request({ type: 'enabled', enabled: !state?.enabled })}>
          <i aria-hidden="true" />{state?.enabled ? zh ? '已开启' : 'On' : zh ? '已关闭' : 'Off'}
        </button>
      </div>
      {state && <form className="mobile-access-actions" onSubmit={event => {
        event.preventDefault();
        if (draftName?.trim()) void request({ type: 'host.rename', name: draftName.trim() });
      }}>
        <label>{zh ? '本机名称' : 'Device name'} <input value={draftName ?? state.hostName ?? ''} maxLength={80} onChange={event => setDraftName(event.target.value)} /></label>
        <button type="submit" disabled={busy || !draftName?.trim() || draftName.trim() === state.hostName}>{zh ? '保存名称' : 'Save name'}</button>
      </form>}
      {state?.enabled ? <ConnectionBoard peers={pcs} state={state} busy={busy} issue={error}
        toggle={() => void request({type:'remote',enabled:!state.remoteEnabled})}
        retry={() => void request({type:'remote.retry'})}/>
        : (error || state?.error) && <p role="alert" className="mobile-access-error">{error || state?.error}</p>}
    </section>
    <ComputerSettings computers={computers}/>
    <section className="mobile-access-card pc-phone">
      <div className="mobile-access-row">
      <div><h3>{zh?'连接手机':'Connect a phone'}</h3>
        <p>{zh?'在手机上选择附近的电脑，或扫码连接本机。':'Choose a nearby computer on your phone or scan its QR code.'}</p></div>
      <div className="mobile-access-actions"><button className="mobile-access-scan"  disabled={!state?.enabled || busy} type="button" onClick={() => void request({ type: 'pair' })}>
        <Icon name="scan-qr-code" />{pairing ? zh ? '刷新二维码' : 'Refresh QR code' : zh ? '显示手机配对二维码' : 'Show phone pairing QR code'}
      </button>{pairing && <button type="button" disabled={busy} onClick={() => void request({ type: 'pair.cancel' })}>{zh ? '收起二维码' : 'Hide QR code'}</button>}</div>
      </div>
      {pairing && <div className="mobile-access-pairing">
        <img alt={zh ? '手机配对二维码' : 'Phone pairing QR code'} src={pairing.image} width={288} height={288} />
        <div><strong>{zh ? '用手机 App 扫码' : 'Scan in the mobile app'}</strong>
          <p>{zh ? '二维码五分钟内有效，仅供本人手机，配对后可访问本机伙伴聊天和附件。过期不影响已连接的手机。' : 'For your own use only. The code expires after five minutes. Existing pairings remain valid.'}</p>
          {state?.remoteStatus !== 'ready' && <p>{zh ? '现在可以连接附近的手机。远程入口就绪后，二维码会自动更新。' : 'Nearby phones can connect now. This code updates when remote access is ready.'}</p>}</div>
      </div>}
    </section>
    <section className="mobile-access-card">
      <div className="mobile-access-row"><h3>{zh ? '已配对设备' : 'Paired devices'}</h3><button type="button" disabled={busy || !state} onClick={() => void request({ type: 'device.cleanup' })}>{zh ? '清理失效连接' : 'Clear expired connections'}</button></div>
      {notice && <p role="status">{notice}</p>}
      {!state?.devices.length && !pcs?.length && <p>{zh ? '暂无设备' : 'No paired devices'}</p>}
      <ComputerSettings devices computers={computers}/>
      {state?.devices.slice().sort((a, b) => Number(b.connected) - Number(a.connected) || b.createdAt.localeCompare(a.createdAt)).map(device => <div className="mobile-access-row mobile-access-device" key={device.id}>
        <div className="mobile-device-identity"><strong>{device.name}</strong><small>{zh?'手机 · ':'Phone · '}</small>
          <span className="mobile-device-status" data-online={device.connected}>{device.released ? zh ? '已取消配对' : 'Unpaired' : device.paused ? zh ? '已暂停' : 'Paused' : device.connected ? zh ? '在线' : 'Online' : zh ? '离线' : 'Offline'}</span>
          <p>{device.lastSeen && !device.connected ? zh ? '上次在线' : 'Last seen' : zh ? '配对于' : 'Paired'} {new Date(device.lastSeen && !device.connected ? device.lastSeen : device.createdAt).toLocaleString(zh ? 'zh-CN' : 'en')} · {device.id.slice(0, 6)}</p></div>
        <div className="mobile-access-actions">
          <button type="button" role="switch" aria-checked={!!device.pushEnabled} className="mobile-push-toggle"
            disabled={busy || device.released || !device.pushEnabled && (!device.connected || !device.supportsPush || device.paused)}
            title={!device.connected ? zh ? '手机在线时可开启' : 'Connect the phone to enable' : !device.supportsPush ? zh ? '请更新手机端' : 'Update the mobile app' : undefined}
            onClick={() => void request({ type: 'device.push', id: device.id, enabled: !device.pushEnabled })}>
            <i aria-hidden="true" />{zh ? '信息推送' : 'Message alerts'}
          </button>
          <button type="button" disabled={busy || device.released} onClick={() => void request({ type: device.paused ? 'device.resume' : 'device.pause', id: device.id })}>
            {device.released ? zh ? '已取消配对' : 'Unpaired' : device.paused ? zh ? '允许重连' : 'Allow reconnect' : zh ? '断开连接' : 'Disconnect'}
          </button>
          {removeId === device.id ? <><button type="button" disabled={busy} onClick={() => void request({ type: 'device.remove', id: device.id })}>{zh ? '确认删除' : 'Confirm removal'}</button><button type="button" onClick={() => setRemoveId(undefined)}>{zh ? '取消' : 'Cancel'}</button></>
            : <button type="button" disabled={busy} onClick={() => setRemoveId(device.id)}>{zh ? '删除设备' : 'Remove device'}</button>}
        </div>
      </div>)}
    </section>
  </div>;
}
