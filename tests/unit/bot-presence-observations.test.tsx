// @vitest-environment happy-dom
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type {
  BotEvent,
  BotPresenceObservationPage,
  BotRequest,
  BotResponse,
  WorldlineBoxBotApi,
} from '../../src/shared/companion-bot';
import { BotPresenceObservations } from '../../src/renderer/companion-bot/BotPresenceObservations';
import { BotObservationMediaViewer } from '../../src/renderer/companion-bot/BotObservationMediaViewer';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const day = '2026-12-07',
  at = new Date(2026, 11, 7, 9, 30).getTime(),
  batch = crypto.randomUUID();
const screen = crypto.randomUUID(),
  clip = crypto.randomUUID(),
  speech = crypto.randomUUID();
const base: BotPresenceObservationPage = {
  batches: [{ id: batch, from: at, to: at + 3_000, stage: 'collecting', eligibleAt: at + 300_000 }],
  items: [
    { id: screen, batchId: batch, kind: 'screen', from: at, to: at + 1000, fileState: 'available', observations: 4 },
    { id: clip, batchId: batch, kind: 'clip', from: at, to: at + 3000, fileState: 'cleared', processing: 'ready' },
    {
      id: speech,
      batchId: batch,
      kind: 'audio',
      from: at + 500,
      to: at + 2200,
      startSeconds: 0.5,
      endSeconds: 2.2,
      text: '上午九点开门。',
      processing: 'ready',
    },
  ],
  groups: [
    {
      id: crypto.randomUUID(),
      batchId: batch,
      from: at,
      to: at + 3_000,
      screens: 3,
      clips: 1,
      messages: 2,
      utterances: 1,
      representativeIds: [screen],
      duplicates: 3,
      excerpts: [
        { id: speech, at: at + 500, kind: 'audio', text: '上午九点开门。' },
        { id: 'message', at, kind: 'message', text: '私聊里说的原话。' },
      ],
    },
  ],
  totals: { screens: 89, motion: 18, clips: 73, utterances: 215, messages: 2, processingClips: 3 },
  nextOffset: 3,
  nextGroupOffset: 12,
};

it('loads only the latest recorded day, bounds a thousand intervals, and browses the calendar without loading other days', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const requests: BotRequest[] = [];
  const batches = Array.from({ length: 1000 }, (_, index) => ({
    id: crypto.randomUUID(), from: at - index * 10_000, to: at - index * 10_000 + 1_000, stage: 'learned' as const,
  }));
  const api: WorldlineBoxBotApi = {
    onEvent: () => () => undefined,
    async request(input) {
      requests.push(input);
      if (input.type === 'presence.learning.days') return { ok: true, presenceDays: [
        { day, pending: 0, organized: batches.length, indexing: 0, skipped: 0, dayOrganized: true },
      ] };
      if (input.type !== 'presence.learning.observations') throw Error('Unexpected request');
      return { ok: true, presenceObservations: { batches, items: [] } };
    },
  };
  try {
    await act(() => root.render(<BotPresenceObservations api={api} embedded zh={false} companionId="alice" conversationId="private" />));
    expect(requests).toMatchObject([{ type: 'presence.learning.days' }, { type: 'presence.learning.observations', day, limit: 24 }]);
    expect(host.querySelectorAll('.obs-interval-list button')).toHaveLength(25);
    expect(host.querySelectorAll('.obs-intervals option')).toHaveLength(25);
    const click = (selector: string) => act(() => host.querySelector<HTMLButtonElement>(selector)!.click());
    await click('[aria-label="Older intervals"]');
    await click('[aria-label="Previous month"]');
    expect(requests).toHaveLength(2);
    await click('.obs-interval-list button:nth-child(2)');
    expect(requests.at(-1)).toMatchObject({ day, batchId: batches[24]!.id, offset: 0 });
    await click('[aria-label="2026-11-07"]');
    expect(requests.at(-1)).toMatchObject({ day: '2026-11-07', offset: 0 });
    expect(requests.at(-1)).not.toHaveProperty('batchId');
    expect(host.querySelector('.obs-interval-list button')?.getAttribute('aria-pressed')).toBe('true');
  } finally {
    await act(() => root.unmount());
    host.remove();
  }
});

it('updates a due quiet interval and reports a finished review without offering a nonexistent journal', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(at);
  const host=document.createElement('div');
  document.body.append(host);
  const root=createRoot(host), eligibleAt=at+14_300;
  let reads=0;
  const api:WorldlineBoxBotApi={
    onEvent:()=>()=>{},
    async request(req) {
      if (req.type==='presence.learning.days') return {ok:true,presenceDays:[{
        day,pending:0,organized:1,indexing:0,reviewedWithoutDiary:2,skipped:1,dayOrganized:false
      }]};
      if (req.type!=='presence.learning.observations') throw Error('Unexpected request');
      reads++;
      return {ok:true,presenceObservations:{...base,totals:{...base.totals!,messages:0},batches:[{id:batch,from:at,to:at,editable:false,
        ...(Date.now()<eligibleAt ? {stage:'waiting-for-idle' as const,eligibleAt} : {stage:'reviewed' as const})}]}};
    }
  };
  try {
    await act(()=>root.render(<BotPresenceObservations api={api} initialDay={day} companionId="alice" conversationId="private" embedded zh/>));
    const state=()=>host.querySelector('.obs-state-symbol')!.parentElement!.textContent!;
    expect(state()).toContain('待伙伴空闲后整理');
    expect(state()).toContain('09:30:14');
    expect(host.querySelector('.obs-recent-days')?.textContent).toContain('2 批无需写手记 · 1 批已跳过');
    await act(()=>vi.advanceTimersByTimeAsync(14_299));
    expect(reads).toBe(1);
    await act(()=>vi.advanceTimersByTimeAsync(1));
    expect(reads).toBe(2);
    expect(state()).toContain('已审阅，无需写手记');
    expect(state()).not.toMatch(/等待|最早可|成稿后|查看已入记忆的手记/u);
  } finally {
    await act(()=>root.unmount());
    host.remove();
    vi.useRealTimers();
  }
});

it('reads the authorized day and scoped media on demand, pages review groups independently and releases the preview on erasure', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const requests: BotRequest[] = [];
  let event: ((value: BotEvent) => void) | undefined;
  const api: WorldlineBoxBotApi = {
    onEvent: (listener) => {
      event = listener;
      return () => {
        event = undefined;
      };
    },
    request: async (input) => {
      requests.push(input);
      if (input.type === 'presence.learning.media') {
        expect(input).toMatchObject({ day, companionId: 'alice', conversationId: 'private', id: screen });
        return { ok: true, presenceMedia: { mimeType: 'image/jpeg', bytes: Uint8Array.of(1, 2, 3) } };
      }
      if (input.type !== 'presence.learning.observations') throw Error('Unexpected request');
      expect(input).toMatchObject({ day, companionId: 'alice', conversationId: 'private' });
      return {
        ok: true,
        presenceObservations: {
          ...base,
          ...(input.groupOffset ? { groups: [], nextGroupOffset: undefined } : {}),
          ...(input.offset ? { items: [], nextOffset: undefined } : {}),
        },
      };
    },
  };
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test-observation');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  const close = vi.fn();
  try {
    await act(() =>
      root.render(
        <BotPresenceObservations
          {...{
            api,
            initialDay: day,
            companionId: 'alice',
            conversationId: 'private',
            showMain: true,
            zh: true,
            onClose: close,
          }}
        />,
      ),
    );
    const dialog = document.querySelector('dialog')!;
    const button = (name: string) => [...dialog.querySelectorAll('button')].find((item) => item.textContent === name)!;
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ show: true });
    expect(dialog.textContent).toContain('等待时段整理');
    expect(dialog.textContent).toContain('最早可整理于');
    const clipMetric = dialog.querySelector<HTMLButtonElement>('.obs-metrics button[data-kind="clip"]')!;
    const audioMetric = dialog.querySelector<HTMLButtonElement>('.obs-metrics button[data-kind="audio"]')!;
    expect(clipMetric.querySelector('strong')?.textContent).toBe('73');
    expect(audioMetric.querySelector('strong')?.textContent).toBe('215');
    await act(() => audioMetric.click());
    expect(requests.at(-1)).toMatchObject({ filter: 'audio', offset: 0 });
    expect(audioMetric.getAttribute('aria-pressed')).toBe('true');
    await act(() => button('清除筛选').click());
    expect(requests.at(-1)).not.toHaveProperty('filter');
    expect(dialog.textContent).toContain('3 段录像待处理');
    expect(dialog.textContent).toContain('上午九点开门。');
    expect(dialog.textContent).toContain('09:30:00.500');
    expect(dialog.textContent).toContain('00:00.500 – 00:02.200');
    expect(dialog.textContent).toContain('原始素材已清理');
    expect(dialog.textContent).toContain('归并了 3 次重复画面');
    expect(create).not.toHaveBeenCalled();
    const groups = dialog.querySelector('details')!;
    await act(() => {
      groups.open = true;
      button('代表画面 1').click();
    });
    expect(dialog.querySelector('.obs-viewer img')?.getAttribute('alt')).toBe('代表画面 1');
    expect(groups.querySelectorAll('blockquote')).toHaveLength(2);
    expect(groups.textContent).toContain('09:30:00 · 电脑音轨');
    await act(() => dialog.querySelector<HTMLButtonElement>('[aria-label="关闭素材预览"]')!.click());
    await act(() => button('查看屏幕截图').click());
    expect(dialog.querySelector('img')?.getAttribute('src')).toBe('blob:test-observation');
    expect(groups.querySelector('img')).toBeNull();
    expect(revoke).toHaveBeenCalledOnce();
    await act(() => button('下一页预整理').click());
    expect(requests.at(-1)).toMatchObject({ type: 'presence.learning.observations', groupOffset: 12, offset: 0 });
    expect(requests.at(-1)).not.toHaveProperty('show');
    expect(groups.open).toBe(true);
    expect(dialog.querySelector('img')).not.toBeNull();
    expect(create).toHaveBeenCalledTimes(2);
    await act(() => button('下一页').click());
    expect(requests.at(-1)).toMatchObject({ offset: 3, groupOffset: 12 });
    expect(dialog.querySelector('img')).toBeNull();
    expect(revoke).toHaveBeenCalledWith('blob:test-observation');
    await act(() => button('上一页').click());
    await act(() => button('查看屏幕截图').click());
    await act(() => event?.({ type: 'data-cleared', companionId: 'bob' }));
    expect(close).not.toHaveBeenCalled();
    await act(() => event?.({ type: 'data-cleared', companionId: '*' }));
    expect(close).toHaveBeenCalledOnce();
    expect(dialog.textContent).not.toContain('上午九点开门');
    expect(dialog.querySelector('img')).toBeNull();
  } finally {
    await act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  }
});

it('ignores an old room’s pending refresh and late image bytes after a scope change', async () => {
  const host = document.createElement('div'),
    root = createRoot(host),
    pending: ((value: BotResponse) => void)[] = [];
  let initial = true;
  const api: WorldlineBoxBotApi = {
    onEvent: () => () => undefined,
    request: async (input) => {
      if (input.type === 'presence.learning.observations' && input.conversationId === 'new')
        return { ok: true, presenceObservations: { batches: [], items: [] } };
      if (initial && input.type === 'presence.learning.observations' && input.day === day) {
        initial = false;
        return { ok: true, presenceObservations: base };
      }
      return new Promise((done) => pending.push(done));
    },
  };
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:stale');
  const props = {
    api,
    initialDay: day,
    companionId: 'alice',
    conversationId: 'private',
    zh: true,
    onClose: () => undefined,
  };
  try {
    await act(() => root.render(<BotPresenceObservations {...props} />));
    const dialog = document.querySelector('dialog')!;
    await act(() => [...dialog.querySelectorAll('button')].find((el) => el.textContent === '查看屏幕截图')!.click());
    await act(() => [...dialog.querySelectorAll('button')].find((el) => el.textContent === '刷新')!.click());
    expect(pending).toHaveLength(2);
    await act(() => root.render(<BotPresenceObservations {...props} companionId="bob" conversationId="new" />));
    await act(() => {
      pending[0]!({ ok: true, presenceMedia: { mimeType: 'image/jpeg', bytes: Uint8Array.of(1) } });
      pending[1]!({ ok: true, presenceObservations: base });
    });
    expect(create).not.toHaveBeenCalled();
    expect(dialog.textContent).not.toContain('上午九点开门');
    expect(dialog.textContent).toContain('没有可查看的观察明细');
  } finally {
    await act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  }
});

it('reattaches the original video source when StrictMode replays the player ref and releases it on close', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const api: WorldlineBoxBotApi = {
    onEvent: () => () => undefined,
    request: async () => ({ ok: true, presenceMedia: { mimeType: 'video/webm', bytes: Uint8Array.of(1) } }),
  };
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:recording');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  try {
    await act(() => root.render(<StrictMode><BotObservationMediaViewer api={api} companionId="alice" conversationId="private"
      day={day} zh items={[{ key: clip, id: clip, label: '原始录像', stamp: day }]} index={0}
      select={() => undefined} close={() => undefined} /></StrictMode>));
    const video = host.querySelector('video')!;
    expect(video.getAttribute('src')).toBe('blob:recording');
    await act(() => root.render(null));
    expect(video.hasAttribute('src')).toBe(false);
    expect(revoke).toHaveBeenCalledWith('blob:recording');
  } finally {
    await act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  }
});

it('previews only the selected video or sheet and refreshes metadata at a low frequency', async () => {
  vi.useFakeTimers();
  const host = document.createElement('div'),
    root = createRoot(host),
    sheet = crypto.randomUUID();
  const page: BotPresenceObservationPage = {
    ...base,
    items: [
      {
        id: clip,
        batchId: batch,
        kind: 'clip',
        from: at,
        to: at + 3000,
        fileState: 'available',
        processing: 'transcribing',
      },
      { id: sheet, batchId: batch, kind: 'motion', from: at, to: at + 3000, fileState: 'available' },
    ],
  };
  const requests: BotRequest[] = [];
  const api: WorldlineBoxBotApi = {
    onEvent: () => () => undefined,
    request: async (input) => {
      requests.push(input);
      if (input.type === 'presence.learning.observations') return { ok: true, presenceObservations: page };
      if (input.type === 'presence.learning.media')
        return {
          ok: true,
          presenceMedia: { mimeType: input.id === clip ? 'video/webm' : 'image/jpeg', bytes: Uint8Array.of(1) },
        };
      throw Error('Unexpected request');
    },
  };
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:clip').mockReturnValueOnce('blob:sheet');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  try {
    await act(() =>
      root.render(
        <BotPresenceObservations
          api={api}
          initialDay={day}
          companionId="alice"
          conversationId="private"
          zh
          onClose={() => undefined}
        />,
      ),
    );
    const dialog = document.querySelector('dialog')!;
    const click = (name: string) =>
      act(() => [...dialog.querySelectorAll('button')].find((el) => el.textContent === name)!.click());
    expect(dialog.textContent).toContain('正在本机转写');
    expect(create).not.toHaveBeenCalled();
    await click('查看原始录像');
    expect(dialog.querySelector('video')?.controls).toBe(true);
    await click('查看录像拼图');
    expect(revoke).toHaveBeenCalledWith('blob:clip');
    expect(dialog.querySelector('video')).toBeNull();
    expect(dialog.querySelector('img')?.getAttribute('src')).toBe('blob:sheet');
    await act(() => vi.advanceTimersByTimeAsync(29_000));
    expect(requests).toHaveLength(3);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(requests).toHaveLength(4);
    expect(create).toHaveBeenCalledTimes(2);
  } finally {
    await act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});

it('closes an expiring original on time, keeps its sheet accessible, and invalidates a withdrawn open sheet', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(at);
  const sheet = crypto.randomUUID(), deadline = at + 5000;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host), close = vi.fn();
  let listener: ((event: BotEvent) => void) | undefined, withdrawn = false;
  const reads: string[] = [];
  const create = vi.spyOn(URL,'createObjectURL').mockImplementation(()=>'blob:'+reads.at(-1));
  const revoke = vi.spyOn(URL,'revokeObjectURL').mockImplementation(()=>undefined);
  const api: WorldlineBoxBotApi = {
    onEvent(fn) { listener = fn; return () => { listener=undefined; }; },
    async request(input) {
      if (input.type === 'presence.learning.observations') return {ok:true,presenceObservations:{
        ...base,groups:[],items:[
          {id:clip,batchId:batch,kind:'clip',from:at,to:at+3000,fileState:'available',availableUntil:deadline},
          ...(!withdrawn ? [{id:sheet,batchId:batch,kind:'motion' as const,from:at,to:at+3000,fileState:'available' as const}] : []),
        ],
      }};
      if(input.type!=='presence.learning.media')throw Error('Unexpected request');
      reads.push(input.id);
      return {ok:true,presenceMedia:{mimeType:input.id===clip?'video/webm':'image/jpeg',bytes:Uint8Array.of(1)}};
    },
  };
  try {
    await act(()=>root.render(<BotPresenceObservations api={api} initialDay={day} zh companionId="alice" conversationId="private" onClose={close}/>));
    const dialog=document.querySelector('dialog')!, button=(name:string)=>[...dialog.querySelectorAll('button')].find(b=>b.textContent===name);
    expect(dialog.textContent).toContain('原片自动清理于');
    const launch=button('查看原始录像')!;
    launch.focus();
    await act(()=>launch.click());
    expect(reads).toEqual([clip]);
    await act(()=>dialog.querySelector<HTMLButtonElement>('[aria-label="下一份素材"]')!.click());
    expect(dialog.querySelector('.obs-viewer img')).not.toBeNull();
    expect(revoke).toHaveBeenCalledWith('blob:'+clip);
    await act(()=>{ dialog.querySelector<HTMLButtonElement>('[aria-label="关闭素材预览"]')!
      .dispatchEvent(new KeyboardEvent('keydown',{key:'PageUp',bubbles:true})); });
    expect(reads).toEqual([clip,sheet,clip]);
    await act(()=>vi.advanceTimersByTimeAsync(5000));
    expect(dialog.querySelector('.obs-viewer')).toBeNull();
    expect(button('查看原始录像')).toBeUndefined();
    expect(dialog.textContent).toContain('原始素材已清理');
    await act(()=>button('查看录像拼图')!.click());
    withdrawn=true;
    await act(()=>listener?.({type:'changed',conversationId:'other'}));
    await act(()=>vi.advanceTimersByTimeAsync(300));
    expect(dialog.querySelector('.obs-viewer')).not.toBeNull();
    await act(()=>listener?.({type:'changed',conversationId:'private'}));
    await act(()=>vi.advanceTimersByTimeAsync(300));
    expect(dialog.querySelector('.obs-viewer')).toBeNull();
    expect(create).toHaveBeenCalledTimes(4);
    expect(revoke).toHaveBeenCalledTimes(4);
    expect(close).not.toHaveBeenCalled();
  } finally {
    await act(()=>root.unmount()); host.remove(); vi.restoreAllMocks(); vi.useRealTimers();
  }
});
