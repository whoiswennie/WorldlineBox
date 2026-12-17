import { useEffect, useState } from 'react';
import type { ComputerApi, ComputerPeer, ComputerRequest, ComputerState } from '../shared/computer-link';
import type { WorldlineBoxMobileAccessApi } from '../shared/mobile-access';
import { Icon } from './Icons';
import { useLocale } from './i18n';
import './mobile-access-settings.css';
import './computer-link.css';

export function bridge() {
  return (
    window as Window & {
      worldlinebox?: { computerLink?: ComputerApi; mobileAccess?: WorldlineBoxMobileAccessApi };
    }
  ).worldlinebox;
}
export async function computerRequest(input: ComputerRequest) {
  const result = await bridge()?.computerLink?.request(input);
  if (!result?.ok) throw Error(result?.error || '电脑协作不可用。');
  return result;
}
export function useComputers(active: boolean) {
  const [state, setState] = useState<ComputerState>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!active) return;
    let live = true;
    let timer: number;
    async function refresh() {
      try {
        const result = await computerRequest({ type: 'state' });
        if (live) {
          setState(result.state);
          setError('');
        }
      } catch (err) {
        if (live) setError((err as Error).message);
      }
      if (live) timer = window.setTimeout(refresh, 2200);
    }
    void refresh();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [active]);
  return { state, setState, error };
}
export function connectionLabel(peer: ComputerPeer, zh: boolean) {
  if (peer.route === 'online') return zh ? '在线' : 'Online';
  if (peer.paused) return zh ? '已暂停' : 'Paused';
  if (peer.route === 'lan') return zh ? '局域网' : 'LAN';
  if (peer.route === 'remote') return zh ? '远程' : 'Remote';
  if (peer.connecting) return zh ? '连接中' : 'Connecting';
  return zh ? '离线' : 'Offline';
}

export function ComputerSettings({
  devices = false,
  computers,
}: {
  devices?: boolean;
  computers: ReturnType<typeof useComputers>;
}) {
  const zh = useLocale().locale === 'zh-CN';
  const { state, setState, error } = computers;
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const [invitation, setInvitation] = useState('');
  const [entry, setEntry] = useState('');
  const [joined, setJoined] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [copied, setCopied] = useState(false);
  async function request(input: ComputerRequest) {
    setBusy(true);
    setJoined(false);
    setIssue('');
    try {
      const result = await computerRequest(input);
      if (result.state) setState(result.state);
      if (input.type === 'invite' || input.type === 'withdraw') {
        setInvitation(result.invitation ?? '');
        setCopied(false);
      }
      if (input.type === 'join') { setEntry(''); setJoined(true); }
      setConfirm('');
    } catch (err) {
      // Live dial errors are surfaced on the corresponding device row.
      if (input.type !== 'connect') setIssue((err as Error).message);
      else {
        const snapshot = await computerRequest({ type:'state' }).catch(() => undefined);
        if (snapshot?.state) setState(snapshot.state);
        const peer = snapshot?.state?.peers.find(item => item.id === input.peer);
        if (!peer?.connectionIssue && !peer?.route && !peer?.connecting) setIssue((err as Error).message);
      }
    } finally {
      setBusy(false);
    }
  }
  const pcs = state?.peers.filter((p) => !p.phone) ?? [];
  const [receive, setReceive] = useState(false);
  if (!devices)
    return (
      <section className="mobile-access-card pc-link-card">
        <div className="mobile-access-row">
          <h3>{zh ? '连接电脑' : 'Connect a computer'}</h3>
          <div className="pc-directions">
            <button aria-pressed={!receive} onClick={() => setReceive(false)}>
              {zh ? '本机发起' : 'Invite'}
            </button>
            <button aria-pressed={receive} onClick={() => setReceive(true)}>
              {zh ? '输入对方邀请码' : 'Join with code'}
            </button>
          </div>
        </div>
        <p className="pc-trust">
          {zh
            ? '仅配对可信电脑。双方可委托伙伴使用本机应用、执行命令、读写文件、查看桌面并回传结果，使用各自的模型额度。'
            : 'Pair only computers you trust. Both sides can ask companions to use apps, run commands, access files and the desktop, and return results using the host’s model quota.'}
        </p>
        {receive ? (
          <form
            className="pc-code-row"
            onSubmit={(e) => {
              e.preventDefault();
              if (!busy && entry.trim()) void request({ type: 'join', invitation: entry.trim() });
            }}
          >
            <input
              aria-label={zh ? '对方电脑的邀请码' : 'Other computer’s code'}
              value={entry}
              onChange={(e) => { setEntry(e.target.value); setIssue(''); setJoined(false); }}
              maxLength={4096}
              placeholder={zh ? '粘贴另一台电脑生成的邀请码' : 'Paste the other computer’s invitation'}
            />
            <button className="pc-primary" disabled={busy || !state?.running || !entry.trim()}>
              {busy ? zh ? '正在连接…' : 'Connecting…' : zh ? '连接电脑' : 'Connect'}
            </button>
          </form>
        ) : state?.expires && invitation && state.invitationStale ? (
          <div className="mobile-access-row">
            <p role="status">{zh ? '本机远程地址已变化，请重新生成并发送邀请码。' : 'Remote address changed. Send a new invitation.'}</p>
            <button className="pc-primary" disabled={busy || !(state.lan || state.remote)}
              onClick={() => void request({ type: 'invite' })}>{zh ? '重新生成' : 'Regenerate'}</button>
            <button disabled={busy} onClick={() => void request({ type: 'withdraw' })}>{zh ? '撤销' : 'Revoke'}</button>
          </div>
        ) : state?.expires && invitation ? (
          <>
            <div className="pc-code-row">
              <input
                aria-label={zh ? '本机邀请码' : 'Your invitation'}
                value={invitation}
                readOnly
                onFocus={(e) => e.target.select()}
              />
              <button
                className="pc-primary"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(invitation)
                    .then(() => setCopied(true))
                    .catch(() => setIssue(zh ? '请选择邀请码手动复制。' : 'Select the code and copy manually.'))
                }
              >
                <Icon name="copy" size={14} />
                {copied ? (zh ? '已复制' : 'Copied') : zh ? '复制邀请码' : 'Copy code'}
              </button>
              <button disabled={busy} onClick={() => void request({ type: 'withdraw' })}>
                {zh ? '撤销' : 'Revoke'}
              </button>
            </div>
            <p>
              {zh
                ? '在另一台电脑选择「输入对方邀请码」。此码仅可使用一次，有效至 '
                : 'Choose Join with code on the other computer. Single use, expires at '}
              {new Date(state.expires).toLocaleTimeString()}
              {!state.remote && (zh ? ' · 此码仅限局域网' : ' · LAN only')}
            </p>
          </>
        ) : (
          <div className="mobile-access-row pc-invite-row">
            <p>
              {state?.remote
                ? zh ? '邀请码支持局域网和异地连接，5 分钟内有效。' : 'Invite over LAN or remotely. Valid for 5 minutes.'
                : zh ? '本机仅可生成局域网码。异地请用对方的邀请码。' : 'This computer can only issue LAN codes right now. You can join using a remote invitation.'}
            </p>
            <button
              className="pc-primary"
              disabled={busy || !(state?.lan || state?.remote)}
              onClick={() => void request({ type: 'invite' })}
            >
              <Icon name="link" size={15} />
              {zh ? '生成本机邀请码' : 'Generate invitation'}
            </button>
          </div>
        )}
        <div className="pc-feedback" role="status">
          {joined && receive && !error && !issue ? <p>{zh ? '连接成功，可在「伙伴 → 通讯录」中查看。' : 'Connected. Open Companions → Contacts.'}</p> : issue || error
            ? <p className="mobile-access-error" role="alert">{issue || error}</p>
            : receive && pcs.length ? <p>{zh ? '已配对的电脑可用新邀请码更新地址，保留原有会话。' : 'A new code refreshes a paired computer’s address and keeps your chats.'}</p>
            : <p>{zh ? '暂停连接会停止当前协作，解除配对后需重新邀请。' : 'Pause to stop active tasks. Unpairing requires a new invitation.'}</p>}
        </div>
      </section>
    );
  if (!pcs.length) return null;
  return (
    <>
      {issue && (
        <p role="alert" className="mobile-access-error">
          {issue}
        </p>
      )}
      {pcs.map((peer) => (
        <div className="pc-pair mobile-access-device" key={peer.id}>
          <div className="mobile-access-row">
            <div className="mobile-device-identity">
              <strong>{peer.name}</strong>
              <small>{zh ? '电脑 · ' : 'PC · '}</small>
              <span className="mobile-device-status" data-online={!!peer.route}>
                {connectionLabel(peer, zh)} · {peer.id.slice(0, 6)}
              </span>
            </div>
            <div className="mobile-access-actions">
              {!peer.paused && !peer.route && (
                <button
                  disabled={busy || !state?.running || peer.connecting}
                  onClick={() => void request({ type: 'connect', peer: peer.id })}
                >
                  {zh ? '立即连接' : 'Connect now'}
                </button>
              )}
              <button
                disabled={busy}
                onClick={() => void request({ type: 'pause', peer: peer.id, paused: !peer.paused })}
              >
                {peer.paused ? (zh ? '恢复' : 'Resume') : zh ? '暂停连接' : 'Pause'}
              </button>
              {confirm === peer.id ? (
                <>
                  <button disabled={busy} onClick={() => void request({ type: 'remove', peer: peer.id })}>
                    {zh ? '确认解除配对' : 'Confirm unpair'}
                  </button>
                  <button onClick={() => setConfirm('')}>{zh ? '取消' : 'Cancel'}</button>
                </>
              ) : (
                <button disabled={busy} onClick={() => setConfirm(peer.id)}>
                  {zh ? '解除配对' : 'Unpair'}
                </button>
              )}
            </div>
          </div>
          <div className="pc-feedback" role="status">
            {peer.connectionIssue
              ? <p className="mobile-access-error" title={peer.connectionIssue}>{peer.connectionIssue}</p>
              : <p>{peer.agents.length} {zh ? '位伙伴 · 已信任 · 在「伙伴 → 通讯录」查看' : 'companions · Trusted · Companions → Contacts'}</p>}
          </div>
        </div>
      ))}
    </>
  );
}
