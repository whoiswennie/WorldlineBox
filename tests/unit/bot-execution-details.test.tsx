// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { BotExecution, BotMessage } from '../../src/shared/companion-bot';
import { BotMessageBody } from '../../src/renderer/companion-bot/BotMessageBody';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | undefined, host: HTMLDivElement;
const message: BotMessage = { id: 'reply', eventId: 'event', conversationId: 'room', senderId: 'fish', senderName: '大肥鱼', status: 'running', content: '', sequence: 2, createdAt: '2026-11-09T06:00:00Z' };
const execution: BotExecution = { sessionId: 'fresh-dsh-session', status: 'running', steps: [{ id: '1', type: 'tool_call', summary: '正在读取资料', toolName: 'read_file', text: '原始工具调用内容', at: message.createdAt }] };
afterEach(async () => { await act(() => root?.unmount()); root = undefined; host?.remove(); });
async function render(item: BotMessage, answer = vi.fn(async () => ({ ok: true })),proceed?:(requestId:string)=>Promise<{ok:boolean;error?:string}>) {
  if (!root) { host = document.createElement('div'); document.body.append(host); root = createRoot(host); }
  await act(() => root!.render(<BotMessageBody message={item} streamedText="流式正文" statusText="正在回复" locale="zh-CN" onAnswer={answer} onContinue={proceed} />));
  return answer;
}
it('keeps necessary live controls outside the bubble and removes completed execution chrome', async () => {
  await render({ ...message, execution });
  expect(host.querySelector('.bot-message-bubble .bot-execution')).toBeNull();
  const toggle = host.querySelector<HTMLButtonElement>('.bot-message-progress .bot-execution-toggle')!;
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(toggle.textContent).toContain('正在读取资料');
  await act(() => toggle.click());
  expect(host.querySelector('.bot-execution-contents')?.textContent).toContain('读取文件');
  expect(host.querySelector('.bot-message-text')?.textContent).toBe('流式正文');
  await render({ ...message, status: 'sent', content: '**最终答复**', execution: { ...execution, status: 'succeeded' } });
  expect(host.querySelector('.bot-execution,.bot-message-progress')).toBeNull();
  expect(host.querySelector('.bot-message-text strong')?.textContent).toBe('最终答复');
  expect(host.querySelector('.bot-message-text')?.textContent).not.toContain('流式正文');
});
it('offers explicit native continuation and retries the same command without duplicating an accepted continuation',async()=>{
  let ok=false;const proceed=vi.fn(async()=>({ok,error:ok?undefined:'暂时断开'}));
  await render({...message,status:'failed',execution:{...execution,status:'failed',continuation:{checkpoint:77}}},undefined,proceed);
  expect(host.querySelector('.bot-execution-status')?.textContent).toBe('等待继续');
  const button=host.querySelector<HTMLButtonElement>('.bot-execution-continuation button')!;
  await act(()=>button.click());expect(proceed).toHaveBeenCalledWith(expect.any(String),'继续');expect(host.querySelector('[role=alert]')?.textContent).toBe('暂时断开');
  ok=true;await act(()=>button.click());expect(proceed).toHaveBeenCalledTimes(2);expect(proceed.mock.calls[0]).toEqual(proceed.mock.calls[1]);expect(button.disabled).toBe(true);
});
it('shows the native action without loop counts or reasoning fragments in the chat summary', async () => {
  await render({ ...message, execution: { ...execution, steps: [{ id: 'call', type: 'tool_call', at: message.createdAt, nativeStep: 4, toolName: 'pwsh', text: JSON.stringify({ description: '导出 56 张示例图片', command: 'secret command is never used as the description' }), summary: '开始调用工具', sequence: 8 }] } });
  expect(host.querySelector('.bot-execution-status')?.textContent).toBe('运行命令 · 导出 56 张示例图片');
  expect(host.querySelector('.bot-execution-toggle')?.getAttribute('aria-expanded')).toBe('false');
  expect(host.querySelector('.bot-execution-status')?.textContent).not.toContain('secret command');
  await render({ ...message, execution: { ...execution, steps: [{ id: 'think', type: 'reasoning', at: message.createdAt, nativeStep: 5, text: '先读取图片。\n\n已完成图片读取，接下来核对结果。', sequence: 9 }] } });
  expect(host.querySelector('.bot-execution-status')?.textContent).toBe('正在整理思路');
});
it('shows concrete DSH actions and preserves inspection of an earlier step as new steps arrive', async () => {
  const step = (nativeStep: number, toolName: string, args: object) => ({
    id: String(nativeStep), type: 'tool_call', at: message.createdAt, toolName, nativeStep, sequence: nativeStep,
    text: JSON.stringify(args), summary: '开始调用工具',
  });
  const steps = [step(1, 'dsh_launcher', { type: 'list', view: 'instances' }),
    step(2, 'dsh_plugins_edit', { action: 'install', target: 'dsh-bili-scroll', version: '2.5.4' })];
  await render({ ...message, execution: { ...execution, steps } });
  expect(host.querySelector('.bot-execution-status')?.textContent).toBe('安装插件 · dsh-bili-scroll · 2.5.4');
  const click = (selector: string) => act(() => host.querySelector<HTMLButtonElement>(selector)!.click());
  await click('.bot-execution-toggle');
  await click('.bot-trace-flow button');
  await render({ ...message, execution: { ...execution, steps: [...steps, step(3, 'dsh_plugins_read', { action: 'detail', target: 'ui-cua' })] } });
  expect(host.querySelector('.bot-trace-inline')?.textContent).toContain('dsh_launcher');
  expect(host.querySelector('.bot-trace-inline pre')?.textContent).toContain('instances');
  expect(document.querySelector('.bot-trace-dialog')).toBeNull();
  await click('.bot-trace-open');
  await act(() => document.querySelector<HTMLButtonElement>('.bot-trace-list button')!.click());
  expect(document.querySelector('.bot-trace-inspector h3')?.textContent).toBe('查看 DSH 实例');
  await act(() => document.querySelector<HTMLButtonElement>('.bot-trace-meta button')!.click());
  expect(document.querySelector('.bot-trace-inspector p')?.textContent).toBe('自动电脑操作');
});

it('distinguishes completed tool calls from blocked DSH actions and jumps back to errors', async () => {
  const step = { type: 'tool_call', at: message.createdAt, status: 'completed', toolName: 'dsh_launcher' };
  await render({ ...message, execution: { ...execution, steps: [
    { ...step, id: 'blocked', nativeStep: 1, text: '{"type":"instance.stop"}', output: '{"status":"blocked"}' },
    { ...step, id: 'restart', nativeStep: 2, toolName: 'dsh_plugins_edit', text: '{"action":"toggle","enabled":true,"target":"ui-cua"}',
      output: '{"ok":true,"result":{"data":{"application":"restart-required"}}}' },
  ] } });
  await act(() => host.querySelector<HTMLButtonElement>('.bot-execution-toggle')!.click());
  expect(host.querySelector('.bot-trace-flow')?.textContent).toContain('需重启');
  expect(host.querySelector('.bot-trace-flow [data-done=true]')).toBeNull();
  await act(() => host.querySelector<HTMLButtonElement>('.bot-trace-issues')!.click());
  expect(document.querySelector('.bot-trace-meta')?.textContent).toContain('被占用');
  expect(document.querySelectorAll('.bot-trace-list button')).toHaveLength(1);
});

it('condenses long runs, keeps successful retries in view, and lets users search the full history', async () => {
  const steps: BotExecution['steps'] = Array.from({ length: 170 }, (_, i) => ({
    id: 'call-' + i, type: 'tool_call', nativeStep: i + 1, at: message.createdAt, sequence: i,
    toolName: i % 2 ? 'pwsh' : 'read_image', status: i === 15 ? 'failed' : 'completed',
    text: JSON.stringify({ description: i % 2 ? '检查登录状态' : '查看登录页面' }), output: i === 15 ? 'retry' : 'ok',
  }));
  steps.push({ id: 'last', type: 'reasoning', text: 'Let me write final.', nativeStep: 171, at: message.createdAt, sequence: 170 });
  await render({ ...message, execution: { ...execution, steps } });
  await act(() => host.querySelector<HTMLButtonElement>('.bot-execution-toggle')!.click());
  const flow = host.querySelector('.bot-trace-flow')!;
  expect(flow.querySelectorAll('li')).toHaveLength(2);
  expect(flow.textContent).toContain('检查登录状态');
  expect(host.querySelector('.bot-execution')?.textContent).not.toMatch(/171|次工具|第\s*\d+\s*步|Let me write final|失败/);
  await act(() => host.querySelector<HTMLButtonElement>('.bot-trace-open')!.click());
  const input = document.querySelector<HTMLInputElement>('.bot-trace-index input')!;
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '查看登录页面');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(document.querySelectorAll('.bot-trace-list button')).toHaveLength(85);
  await act(() => document.querySelector<HTMLButtonElement>('.bot-trace-close')!.click());
  expect(document.querySelector('.bot-trace-dialog')).toBeNull();
  await act(() => host.querySelector<HTMLButtonElement>('.bot-trace-issues')!.click());
  expect(document.querySelector('.bot-trace-inspector')?.textContent).toContain('retry');
});

it('uses native sequence after coalescing parallel calls rather than showing an older array entry', async () => {
  await render({ ...message, execution: { ...execution, steps: [{ id: 'r', type: 'reasoning', at: message.createdAt, text: '下一步核对文件', sequence: 12 }, { id: 'tool', type: 'tool_call', at: message.createdAt, toolName: 'read_file', text: '{"path":"report.md"}', sequence: 11 }] } });
  expect(host.querySelector('.bot-execution-status')?.textContent).toBe('正在整理思路');
});
it('offers a compact one-click continuation outside the bubble only after interruption is confirmed', async () => {
  const proceed = vi.fn(async () => ({ ok: true }));
  await render({ ...message, status: 'cancelled', execution: { ...execution, status: 'cancelled', interruption: { state: 'stopping' } } }, undefined, proceed);
  expect(host.querySelector('.bot-message-bubble')).toBeNull();
  expect(host.querySelector('.bot-execution-toggle')).toBeNull();
  expect(host.querySelector('.is-interrupted [role=status]')?.textContent).toContain('正在停止');
  expect(host.querySelector<HTMLButtonElement>('.is-interrupted button')!.disabled).toBe(true);
  await render({ ...message, status: 'cancelled', execution: { ...execution, status: 'cancelled', interruption: { state: 'ready' } } }, undefined, proceed);
  const button = host.querySelector<HTMLButtonElement>('.is-interrupted button')!;
  expect(button.textContent).toBe('继续'); expect(button.disabled).toBe(false);
  const field = host.querySelector('textarea')!;
  await act(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '只处理剩下的'); field.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(() => button.click()); await act(() => button.click());
  expect(proceed).toHaveBeenCalledExactlyOnceWith(expect.any(String), '只处理剩下的');
  expect(button.disabled).toBe(true);
});
it('offers Continue on a terminal error and requires a fresh instruction only if the original request was revoked', async () => {
  const proceed = vi.fn(async () => ({ok:true}));
  const failed = { ...message, status:'cancelled' as const, content:'' };
  await render({...failed,execution:{status:'cancelled',steps:[],followup:'context-changed'}},undefined,proceed);
  expect(host.textContent).toContain('任务未完成');
  expect(host.textContent).not.toContain('已停止');
  await act(() => host.querySelector<HTMLButtonElement>('.bot-execution-continuation button')!.click());
  expect(proceed).toHaveBeenCalledExactlyOnceWith(expect.any(String),'继续');
  await render({...failed,id:'new-message',execution:{status:'cancelled',steps:[],followup:'new-instruction'}},undefined,proceed);
  const field = host.querySelector('textarea')!, button = host.querySelector<HTMLButtonElement>('.bot-execution-continuation button')!;
  expect(field.required).toBe(true);
  expect(button.disabled).toBe(true);
  await act(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(field,'再核对一次'); field.dispatchEvent(new Event('input',{bubbles:true})); });
  expect(button.disabled).toBe(false);
  await act(() => button.click());
  expect(proceed).toHaveBeenLastCalledWith(expect.any(String),'再核对一次');
});
it('keeps each reply session and its collapsed state separate from other messages', async () => {
  await render({ ...message, execution });
  await act(() => host.querySelector<HTMLButtonElement>('.bot-execution-toggle')!.click());
  await render({ ...message, id: 'new-reply', execution: { ...execution, sessionId: 'other-dsh-session' } });
  expect(host.querySelector('.bot-execution-toggle')?.getAttribute('aria-expanded')).toBe('false');
  expect(host.querySelector('.bot-execution')?.getAttribute('data-native-session')).toBe('other-dsh-session');
  expect(host.querySelector('.bot-execution-contents')?.textContent).not.toContain('fresh-dsh-session');
});
it('shows one coherent thinking section per native loop step, including legacy saved token fragments',async()=>{
  const at=message.createdAt;
  const steps:BotExecution['steps']=[{id:'start',type:'status',summary:'开始处理任务',at},
    {id:'loop',type:'status',summary:'开始第 1 步处理',at},
    ...['用户','让我','自我介绍'].map((text,index)=>({id:'reason-'+index,type:'reasoning',text,at}))];
  await render({...message,execution:{...execution,steps}});
  await act(() => host.querySelector<HTMLButtonElement>('.bot-execution-toggle')!.click());
  expect(host.querySelector('.bot-execution-contents')?.textContent).not.toContain('用户让我自我介绍');
  await act(() => host.querySelector<HTMLButtonElement>('.bot-trace-open')!.click());
  expect(document.querySelectorAll('.bot-trace-list button')).toHaveLength(1);
  expect(document.querySelector('.bot-trace-inspector pre')?.textContent).toBe('用户让我自我介绍');
  expect(host.querySelector('.bot-execution-contents')?.textContent).not.toContain('开始处理任务');
});
it('answers the exact DSH question, preserves failed input for retry, and prevents duplicate accepted answers', async () => {
  let ok = false;
  const answer = vi.fn(async () => ({ ok, error: ok ? undefined : '连接中断' }));
  await render({ ...message, execution: { ...execution, question: { id: 'question-1', text: '选择保存位置？' } } }, answer);
  expect(host.querySelector('.bot-execution-question')?.textContent).toContain('选择保存位置？');
  const field = host.querySelector<HTMLTextAreaElement>('.bot-execution-question textarea')!;
  await act(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '工作区目录'); field.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(() => host.querySelector<HTMLButtonElement>('.bot-execution-question button')!.click());
  expect(answer).toHaveBeenCalledWith('question-1', '工作区目录');
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('连接中断'); expect(field.value).toBe('工作区目录');
  ok = true; await act(() => host.querySelector<HTMLButtonElement>('.bot-execution-question button')!.click());
  expect(host.querySelector('.bot-execution-question textarea')).toBeNull();
  expect(host.querySelector('.bot-execution-question [role="status"]')?.textContent).toContain('已回复');
  expect(answer).toHaveBeenCalledTimes(2);
});
