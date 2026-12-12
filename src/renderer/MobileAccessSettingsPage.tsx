import { useEffect, useState } from 'react';
import type { MobileSettingsRequest, MobileSettingsResult, MobileSettingsState, WorldlineBoxMobileAccessApi } from '../shared/mobile-access';
import { Icon } from './Icons';
import { useLocale } from './i18n';
import './mobile-access-settings.css';

export function MobileAccessSettingsPage({ api }: { api?: WorldlineBoxMobileAccessApi }) {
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

  return <div className="mobile-access-settings">
    <section className="mobile-access-card">
      <div className="mobile-access-row">
        <div className="mobile-access-heading"><span className="mobile-access-symbol"><Icon name="link" size={22} /></span>
          <div><h3>{zh ? '手机连接' : 'Phone connection'}</h3>
          <p>{zh ? '在手机上选择这台电脑并核对连接码，或扫描下方二维码。配对一次，之后自动重连。' : 'Select this computer on your phone and confirm the code, or scan the QR below. Paired phones reconnect automatically.'}</p></div></div>
        <button type="button" role="switch" className="mobile-push-toggle"
          aria-label={zh ? '允许手机连接' : 'Allow phone connections'} aria-checked={!!state?.enabled}
          disabled={busy || !state} onClick={() => void request({ type: 'enabled', enabled: !state?.enabled })}>
          <i aria-hidden="true" />{state?.enabled ? zh ? '已开启' : 'On' : zh ? '已关闭' : 'Off'}
        </button>
      </div>
      {state && <form className="mobile-access-actions" onSubmit={event => {
        event.preventDefault();
        if (draftName?.trim()) void request({ type: 'host.rename', name: draftName.trim() });
      }}>
        <label>{zh ? '附近手机看到的电脑名称' : 'Name shown to nearby phones'} <input value={draftName ?? state.hostName ?? ''} maxLength={80} onChange={event => setDraftName(event.target.value)} /></label>
        <button type="submit" disabled={busy || !draftName?.trim() || draftName.trim() === state.hostName}>{zh ? '保存名称' : 'Save name'}</button>
      </form>}
      {state?.enabled && <div className="mobile-access-routes">
        <span data-ready={!!state.lanReady}>{zh ? '附近' : 'Nearby'} · {state.lanReady ? zh ? '可连接' : 'Ready' : zh ? '等待网络' : 'Waiting for network'}</span>
        <span data-ready={state.remoteStatus === 'ready'}>{zh ? '远程' : 'Remote'} · {!state.remoteEnabled ? zh ? '未启用' : 'Off' : state.remoteStatus === 'ready' ? zh ? '可连接' : 'Ready' : state.remoteStatus === 'connecting' ? zh ? '连接中' : 'Connecting' : zh ? '暂不可用' : 'Unavailable'}</span>
        <button type="button" disabled={busy} onClick={() => void request({ type: 'remote', enabled: !state.remoteEnabled })}>
          {state.remoteEnabled ? zh ? '关闭远程入口' : 'Disable remote access' : zh ? '启用远程入口' : 'Enable remote access'}
        </button>
      </div>}
      {state?.enabled && state.remoteEnabled && state.endpointMode !== 'fixed' && <p>
        {zh ? '外出时通过 Cloudflare 连接。电脑会把加密的临时地址同步到 Pkarr 公共网络，供已配对手机自动找回。' : 'Away from home, phones connect via Cloudflare. Encrypted temporary addresses are synced to the public Pkarr network for paired phones.'}
      </p>}
      {state?.recoveryStatus === 'retrying' && <p role="status">{zh ? '暂时无法同步新地址，正在重试。已连接的手机可以继续使用。' : 'Retrying address updates. Connected phones can continue using the app.'}</p>}
      {state?.lan && state.lan.hosts.length > 0 && <details>
        <summary>{zh ? '连接详情' : 'Connection details'}</summary>
        <p>{zh ? '局域网配对地址' : 'Local pairing addresses'} · {state.lan.hosts.map(host => host + ':' + state.lan!.port).join(' / ')}</p>
      </details>}
      {state?.lanReady && state.discoveryStatus === 'unavailable' && <p role="status">{zh ? '附近电脑发现服务暂不可用，正在重试。也可以用手机扫描配对二维码。' : 'Nearby discovery is unavailable and will retry. You can also scan the pairing code.'}</p>}
      {(error || state?.error) && <p role="alert" className="mobile-access-error">{error || state?.error}</p>}
      <div className="mobile-access-actions"><button className="mobile-access-scan" disabled={!state?.enabled || busy} type="button" onClick={() => void request({ type: 'pair' })}>
        <Icon name="scan-qr-code" />{pairing ? zh ? '刷新二维码' : 'Refresh QR code' : zh ? '显示配对二维码' : 'Show pairing QR code'}
      </button>{pairing && <button type="button" disabled={busy} onClick={() => void request({ type: 'pair.cancel' })}>{zh ? '收起二维码' : 'Hide QR code'}</button>}</div>
      {pairing && <div className="mobile-access-pairing">
        <img alt={zh ? '手机配对二维码' : 'Phone pairing QR code'} src={pairing.image} width={288} height={288} />
        <div><strong>{zh ? '用手机 App 扫码' : 'Scan in the mobile app'}</strong>
          <p>{zh ? '二维码五分钟内有效，仅供本人配对。过期不影响已连接的手机。' : 'For your own use only. The code expires after five minutes. Existing pairings remain valid.'}</p>
          {state?.remoteStatus !== 'ready' && <p>{zh ? '现在可以连接附近的手机。远程入口就绪后，二维码会自动更新。' : 'Nearby phones can connect now. This code updates when remote access is ready.'}</p>}</div>
      </div>}
    </section>
    <section className="mobile-access-card">
      <div className="mobile-access-row"><h3>{zh ? '已配对设备' : 'Paired devices'}</h3><button type="button" disabled={busy || !state} onClick={() => void request({ type: 'device.cleanup' })}>{zh ? '清理失效连接' : 'Clear expired connections'}</button></div>
      {notice && <p role="status">{notice}</p>}
      {!state?.devices.length && <p>{zh ? '暂无设备' : 'No paired devices'}</p>}
      {state?.devices.slice().sort((a, b) => Number(b.connected) - Number(a.connected) || b.createdAt.localeCompare(a.createdAt)).map(device => <div className="mobile-access-row mobile-access-device" key={device.id}>
        <div className="mobile-device-identity"><strong>{device.name}</strong>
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
