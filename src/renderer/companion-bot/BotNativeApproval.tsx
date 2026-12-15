import { useState } from 'react';
import type { BotPendingAction, BotRequest, BotResponse } from '../../shared/companion-bot';
import { BotIcon } from './BotIcon';

export function BotNativeApproval({ item, actor, zh, request, refresh }: {
  item: BotPendingAction; actor?: string; zh: boolean;
  request(input: BotRequest): Promise<BotResponse>; refresh(): Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  async function respond(approved: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      await request({type:'execution.approval', messageId:item.messageId, approvalId:item.id, approved});
      await refresh();
    } finally { setBusy(false); }
  }
  const system = item.scope === 'system-input';
  const reply = item.nativeIntent === 'reply';
  const label = reply ? zh ? '等待你在 DSH 中回复' : 'Reply needed in DSH'
    : item.nativeIntent === 'plan' ? zh ? '等待你审核计划' : 'Review the plan in DSH'
    : zh ? '等待确认' : 'Needs your approval';
  const detail = system ? zh ? '允许本会话直接控制键盘和鼠标，可能打断你当前的操作。' : 'Keyboard and mouse control for this session may interrupt your work.'
    : zh ? '允许本会话打开、查看、截屏并操作该应用。' : 'Allow launching, viewing, capturing and controlling this app for this session.';
  return <section className="bot-native-approval">
    <BotIcon name={reply?'chat':'lock'}/>
    <div role="status">
      <strong>{actor} · {label}{!item.nativeIntent && item.text && <> · <bdi>{system && !zh ? 'Keyboard and mouse' : item.text}</bdi></>}</strong>
      {item.scope && <div>{detail}</div>}
    </div>
    <div className="bot-native-choices">
      <button type="button" onClick={() => void request({type:'execution.workbench',messageId:item.messageId})}>
        {reply ? zh ? '前往回复' : 'Reply in DSH' : zh ? '查看 DSH' : 'Open DSH'}
      </button>
      {item.scope && <>
        <button type="button" disabled={busy} onClick={() => void respond(false)}>{zh?'拒绝':'Deny'}</button>
        <button type="button" disabled={busy} onClick={() => void respond(true)}>{zh?'允许本会话':'Allow this session'}</button>
      </>}
    </div>
  </section>;
}
