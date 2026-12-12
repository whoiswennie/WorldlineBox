// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BotCompanion, BotRequest, BotResponse, PublicFigures, WorldlineBoxBotApi } from '../../src/shared/companion-bot';
import { DEFAULT_BOT_COMPANION_ID } from '../../src/shared/builtin-bot-companions';
import { BotCompanionEditor } from '../../src/renderer/companion-bot/BotCompanionEditor';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root, host: HTMLDivElement;
beforeEach(() => { host = document.body.appendChild(document.createElement('div')); root = createRoot(host); });
afterEach(async () => { await act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); });

const person: BotCompanion = { id: 'summer', name: '夏日', persona: '爱自然', createdAt: '2026-12-01T12:00:00Z' };
const image = 'data:image/png;base64,AQID';
const profile: PublicFigures = {
  summary: '身份介绍', visual: '金色眼睛', revision: 'a'.repeat(64), figures: [{ label: '日常', image }],
};
const button = (text: string) => Array.from(host.querySelectorAll('button'))
  .find(node => node.getAttribute('aria-label') === text || node.textContent === text)!;
const click = (text: string) => act(() => button(text).click());
async function fill(selector: string, value: string) {
  const element = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  await act(() => {
    const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function mount(override?: (request: BotRequest) => BotResponse | Promise<BotResponse> | undefined, companion = person) {
  const requests: BotRequest[] = [], nameSave = vi.fn(async () => ({ ok: true })), refresh = vi.fn();
  const api: WorldlineBoxBotApi = {
    onEvent: () => () => undefined,
    async request(input) {
      requests.push(input);
      const reply = override?.(input);
      if (reply) return reply;
      if (input.type === 'companion.figures.get') return { ok: true, figures: profile };
      if (input.type === 'companion.figures.save')
        return { ok: true, figures: { summary: input.summary, visual: input.visual, figures: input.figures, revision: 'b'.repeat(64) } };
      return { ok: true };
    },
  };
  await act(() => root.render(<BotCompanionEditor api={api} kind="companion" companion={companion} companions={[companion]}
    locale="zh-CN" onSave={nameSave} onPersonaChanged={refresh} onCancel={() => undefined} />));
  expect(requests.some(input => input.type === 'companion.figures.get')).toBe(false);
  await click('基本资料');
  return { requests, nameSave, refresh };
}

it('loads artwork only in the profile and keeps independent, revision-checked edits across tabs', async () => {
  const { requests, nameSave, refresh } = await mount();
  expect(host.querySelector('.bot-figure-preview')).toBeNull();
  await click('预览 日常');
  expect(host.querySelector('.bot-figure-preview')?.getAttribute('src')).toBe(image);
  await fill('[name=summary]', '公开的简介');
  await fill('[name=visual]', '绿色长发');
  await fill('[aria-label="形象名称 1"]', '新造型');
  await click('人格模板');
  await click('基本资料');
  expect(requests.filter(input => input.type === 'companion.figures.get')).toHaveLength(1);
  expect(host.querySelector<HTMLInputElement>('[aria-label="形象名称 1"]')?.value).toBe('新造型');
  await click('保存形象设定');
  expect(requests.at(-1)).toEqual({
    type: 'companion.figures.save', companionId: person.id, revision: profile.revision,
    summary: '公开的简介', visual: '绿色长发', figures: [{ label: '新造型', image }],
  });
  expect(nameSave).not.toHaveBeenCalled();
  expect(refresh).toHaveBeenCalledOnce();
  await click('移除 新造型');
  await click('放弃修改');
  expect(button('保存形象设定').disabled).toBe(true);
  await click('移除 新造型');
  await click('保存形象设定');
  expect(requests.at(-1)).toMatchObject({ type: 'companion.figures.save', figures: [], revision: 'b'.repeat(64) });
  await click('人格模板');
  expect(host.querySelector('.bot-figures')).toBeNull();
});

it('validates sizes, types and distinct labels before saving up to four references', async () => {
  const { requests } = await mount();
  const input = host.querySelector<HTMLInputElement>('.bot-figures input[type=file]')!;
  const read = FileReader.prototype.readAsDataURL;
  const loads: Promise<void>[] = [];
  vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader, blob: Blob) {
    loads.push(new Promise(resolve => this.addEventListener('loadend', () => resolve())));
    read.call(this, blob);
  });
  async function upload(...files: File[]) {
    await act(async () => {
      Object.defineProperty(input, 'files', { configurable: true, value: files });
      input.dispatchEvent(new Event('change', { bubbles: true }));
      while (loads.length) await loads.shift();
    });
  }
  await upload(new File(['bad'], 'bad.gif', { type: 'image/gif' }));
  expect(host.querySelector('.bot-figures [role=alert]')?.textContent).toContain('WebP');
  await upload(new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'big.png', { type: 'image/png' }));
  expect(host.querySelector('.bot-figures [role=alert]')?.textContent).toContain('2 MiB');
  const png = () => new File([Uint8Array.of(1, 2, 3)], '日常.png', { type: 'image/png' });
  await upload(png(), png(), png(), png());
  expect(host.querySelector('.bot-figures [role=alert]')?.textContent).toContain('3 张');
  await upload(png(), png(), png());
  expect(host.querySelectorAll('.bot-figure-row')).toHaveLength(4);
  expect(button('添加形象').disabled).toBe(true);
  await fill('[aria-label="形象名称 1"]', '日常 2');
  expect(button('保存形象设定').disabled).toBe(true);
  await fill('[aria-label="形象名称 1"]', '户外');
  await click('保存形象设定');
  expect(requests.at(-1)).toMatchObject({ type: 'companion.figures.save',
    figures: ['户外', '日常 2', '日常 3', '日常 4'].map(label => ({ label, image })) });
});

it('retains the draft after a conflict and ignores a late response after the editor closes', async () => {
  let done!: (reply: BotResponse) => void;
  let first = true;
  const { refresh } = await mount(input => {
    if (input.type !== 'companion.figures.save') return;
    if (first) { first = false; return { ok: false, error: '档案已更新' }; }
    return new Promise<BotResponse>(resolve => { done = resolve; });
  });
  await fill('[name=summary]', '不应丢失');
  await click('保存形象设定');
  expect(host.querySelector('.bot-figures [role=alert]')?.textContent).toContain('档案已更新');
  expect(host.querySelector<HTMLTextAreaElement>('[name=summary]')?.value).toBe('不应丢失');
  await click('保存形象设定');
  await act(() => root.render(null));
  await act(() => done({ ok: true, figures: profile }));
  expect(refresh).not.toHaveBeenCalled();
});

it('leaves built-in references read-only without downloading the custom profile', async () => {
  const { requests } = await mount(undefined, { ...person, id: DEFAULT_BOT_COMPANION_ID });
  expect(host.querySelector('.bot-sheet-references details')).not.toBeNull();
  expect(host.querySelector('.bot-figures')).toBeNull();
  expect(requests.some(input => input.type === 'companion.figures.get')).toBe(false);
});
