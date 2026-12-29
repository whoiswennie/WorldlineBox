// @vitest-environment happy-dom
import { EventEmitter } from 'node:events';
import type { BrowserWindow, WebContents } from 'electron';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { DshApprovalQueue } from '../../src/main/dsh/approval';
import { dshLauncher } from '../../src/preload/bridge/dsh-launcher';
import { LocaleProvider } from '../../src/renderer/i18n';
import { DshApprovalHost } from '../../src/renderer/launcher/DshApprovalDialog';
import { DSH_APPROVAL_CHANNEL, DSH_APPROVAL_CHANGED_CHANNEL, type DshApprovalContent } from '../../src/shared/dsh-approval';

const ipcRenderer = vi.hoisted(() => ({ invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn() }));
vi.mock('electron', () => ({ ipcRenderer }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | undefined;
afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  vi.resetAllMocks();
});

const install: DshApprovalContent = {
  action: 'plugin.install', subject: 'dsh-bili-scroll', version: '2.5.4', source: 'dsh-bili-scroll@2.5.4',
  enabled: true, instance: { name: '我的 DSH', id: 'test-instance', protected: false }, details: '{"instanceId":"test-instance"}',
};

function fixture() {
  const queue = new DshApprovalQueue(), events = new EventEmitter();
  const send = vi.fn((channel: string, value: unknown) => events.emit(channel, {}, value));
  const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false, send }) as unknown as WebContents;
  const parent = { webContents: contents, isDestroyed: () => false, isMinimized: () => false, isVisible: () => true } as BrowserWindow;
  ipcRenderer.on.mockImplementation(events.on.bind(events));
  ipcRenderer.removeListener.mockImplementation(events.removeListener.bind(events));
  ipcRenderer.invoke.mockImplementation(async (channel, value) => {
    expect(channel).toBe(DSH_APPROVAL_CHANNEL);
    return queue.handle(contents, value);
  });
  const ask = (controller = new AbortController(), content = install) => queue.ask(parent, content, '大肥鱼', controller.signal);
  const decision = () => ({ requestId: (queue.handle(contents, undefined) as { requestId: string }).requestId, approved: true });
  const render = async (paused = false) => {
    root ??= createRoot(document.createElement('div'));
    await act(async () => root!.render(<LocaleProvider initialPreference="zh-CN">
      <DshApprovalHost api={dshLauncher} paused={paused} />
    </LocaleProvider>));
  };
  return { queue, parent, ask, decision, contents, send, render, events };
}

it('shows the exact local withdrawal impact, starts on cancel and rejects replay', async () => {
  const { ask, decision, render, queue, contents } = fixture();
  const pending = ask(undefined, { action:'memory.forget', subject:'观鸟', details:'日记原文', withdrawal:{group:true,count:2,excerpt:'日记原文'} });
  await render();
  const receipt = decision();
  const box = document.querySelector('#dsh-approval-summary')!;
  expect(box.textContent).toContain('群聊');
  expect(box.textContent).toContain('日记原文');
  expect(box.textContent).toContain('2 篇');
  expect(document.querySelector('[data-dialog-initial-focus]')?.textContent).toContain('取消');
  await act(async () => (document.querySelector('.dsh-approval-allow') as HTMLButtonElement).click());
  expect(await pending).toBe(true);
  expect(queue.handle(contents, receipt)).toBe(false);
});

it('withdraws the paired review as soon as the same visible request is handled on either surface', async () => {
  const {queue,parent,contents,decision} = fixture(), release = vi.fn();
  const submit: Array<(value:boolean)=>boolean> = [];
  const ask = () => queue.ask(parent,install,'大肥鱼',new AbortController().signal,(_head,decide)=>{
    submit.push(decide); return release;
  });
  const first=ask(),second=ask(),old=decision();
  expect(submit).toHaveLength(1);
  expect(submit[0]!(false)).toBe(true);
  expect(await first).toBe(false);
  expect(queue.handle(contents,old)).toBe(false);
  expect(submit[0]!(true)).toBe(false);
  expect(queue.handle(contents,decision())).toBe(true);
  expect(await second).toBe(true);
  expect(submit[1]!(true)).toBe(false);
  expect(release).toHaveBeenCalledTimes(2);
});

it('limits consent to the visible request in the original window and clears aborted requests', async () => {
  const { queue, ask, decision, contents, send } = fixture();
  const first = ask(), old = decision(), controller = new AbortController(), second = ask(controller);
  const thirdController = new AbortController(), third = ask(thirdController);
  thirdController.abort();
  expect(await third).toBe(false);
  expect(send).toHaveBeenCalledOnce();
  expect(queue.handle({} as WebContents, old)).toBe(false);
  expect(queue.handle(contents, { ...old, approved: 'true' })).toBe(false);
  expect(queue.handle(contents, old)).toBe(true);
  expect(await first).toBe(true);
  expect(decision().requestId).not.toBe(old.requestId);
  expect(queue.handle(contents, old)).toBe(false);
  controller.abort();
  expect(await second).toBe(false);
  expect(send).toHaveBeenLastCalledWith(DSH_APPROVAL_CHANGED_CHANNEL, null);
  expect(contents.listenerCount('destroyed')).toBe(0);
});

it.each(['destroyed', 'render-process-gone', 'did-start-navigation'])('cancels pending requests on %s', async event => {
  const { ask, contents, decision, queue } = fixture();
  const first = ask(), second = ask(), old = decision();
  contents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
  expect(decision()).toEqual(old);
  contents.emit(event, { isMainFrame: true, isSameDocument: false });
  expect(await Promise.all([first, second])).toEqual([false, false]);
  expect(queue.handle(contents, old)).toBe(false);
});

it('presents a late-mounted approval, hides IDs by default, and resets details for the next request', async () => {
  const { ask, render, events } = fixture();
  const first = ask(), second = ask(undefined, { ...install, instance: { ...install.instance!, protected: true }, builds: ['package-a'] });
  await render(true);
  expect(document.querySelector('[role=dialog]')).toBeNull();
  await render();
  const dialog = () => document.querySelector<HTMLElement>('#dsh-approval')!;
  const click = (selector: string) => act(async () => dialog().querySelector<HTMLButtonElement>(selector)!.click());
  expect(dialog().textContent).toContain('允许安装插件');
  expect(dialog().textContent).toContain('大肥鱼');
  expect(dialog().textContent).toContain('dsh-bili-scroll@2.5.4');
  expect(dialog().textContent).toContain('我的 DSH');
  expect(dialog().querySelector('pre')?.hidden).toBe(true);
  await click('.dsh-approval-toggle');
  expect(dialog().querySelector('pre')?.hidden).toBe(false);
  await click('.dsh-approval-allow');
  expect(await first).toBe(true);
  expect(dialog().querySelector('pre')?.hidden).toBe(true);
  expect(dialog().textContent).toContain('独立实例');
  expect(dialog().textContent).toContain('永久');
  expect(dialog().textContent).toContain('package-a');
  expect(dialog().querySelector('.dsh-approval-allow')?.textContent).toContain('保存脚本权限');
  await act(async () => { dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect(await second).toBe(false);
  expect(dialog()).toBeNull();
  await act(() => root!.unmount());
  root = undefined;
  expect(events.listenerCount(DSH_APPROVAL_CHANGED_CHANNEL)).toBe(0);
});

it('does not resurrect a cancelled dialog when a delayed initial read arrives', async () => {
  const { ask, render, queue, contents } = fixture();
  const controller = new AbortController(), result = ask(controller);
  const prompt = queue.handle(contents, undefined);
  let resolve!: (value: unknown) => void;
  ipcRenderer.invoke.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await render();
  await act(async () => { controller.abort(); resolve(prompt); });
  expect(await result).toBe(false);
  expect(document.querySelector('[role=dialog]')).toBeNull();
});
