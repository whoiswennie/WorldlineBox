// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { MobileAccessSettingsPage } from '../../src/renderer/MobileAccessSettingsPage';
import { LocaleProvider } from '../../src/renderer/i18n';
import type { MobileSettingsState } from '../../src/shared/mobile-access';

it('keeps one status panel and the device name draft while the remote entry fails, recovers and fails again', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const rootElement = document.createElement('div');
  document.body.append(rootElement);
  const root = createRoot(rootElement);
  const initial: MobileSettingsState = {
    enabled:true, running:true, lanReady:true, remoteEnabled:true, devices:[], hostName:'我的电脑',
    remoteStatus:'ready', lan:{hosts:['10.0.0.15'],port:47832},
  };
  let state = initial;
  const api = {request:async()=>({ok:true,state})};
  const refresh = async (patch: Partial<MobileSettingsState>) => {
    state = { ...initial, ...patch };
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
  };
  try {
    await act(async () => root.render(<LocaleProvider initialPreference="zh-CN"><MobileAccessSettingsPage api={api}/></LocaleProvider>));
    const board = rootElement.querySelector('.connection-board')!;
    const report = board.querySelector('[role=status]')!;
    const input = rootElement.querySelector<HTMLInputElement>('.mobile-access-actions input')!;
    const invite = rootElement.querySelector('.pc-link-card');
    expect(report.textContent).toContain('异地连接');
    await act(async () => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,'编辑中的名称');
      input.dispatchEvent(new Event('input',{bubbles:true}));
    });
    await refresh({remoteStatus:'unavailable',remoteIssue:'申请临时地址失败。代理认证失败 HTTP 407',
      remoteDiagnostic:{stage:'address',failedStage:'address',retryAt:Date.now()+5000,policy:'global'}});
    expect(report.textContent).toContain('申请临时地址失败 · 代理认证失败 HTTP 407');
    expect(report.textContent?.match(/申请临时地址失败/g)).toHaveLength(1);
    expect(board.querySelector('.connection-actions')!.textContent).toContain('立即重试');
    await refresh({remoteDiagnostic:{stage:'session',lastRecovery:{
      failedAt:Date.now()-5000,failedStage:'address',message:'代理认证失败 HTTP 407',recoveredAt:Date.now()}}});
    expect(report.textContent).toContain('远程入口已恢复');
    expect(report.textContent).not.toContain('407');
    expect(board.querySelector('.connection-details')!.textContent).toContain('HTTP 407');
    await refresh({remoteStatus:'unavailable',remoteIssue:'连接超时',remoteDiagnostic:{stage:'verify'}});
    expect(report.textContent).toContain('验证入口回连失败');
    expect(board.textContent).not.toContain('407');
    expect(rootElement.querySelector('.connection-board')).toBe(board);
    expect(rootElement.querySelector('.pc-link-card')).toBe(invite);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('编辑中的名称');
  } finally {
    await act(async () => root.unmount());
    rootElement.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
