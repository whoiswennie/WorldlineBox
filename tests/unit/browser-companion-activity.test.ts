import { expect, it } from 'vitest';
import { BrowserCompanionActivity } from '../../src/main/browser/companion-activity';
import { companionBrowserArgumentsSchema } from '../../src/shared/companion-browser';

const scope = { companionId: 'alice', companionName: '小爱', conversationId: 'room' };
it('tracks each actual concurrent call and releases it on completion, failure and cancellation', async () => {
  const activity = new BrowserCompanionActivity(() => undefined);
  let release!: () => void;
  const first = activity.run(scope, 'tab1', 'read', undefined, () => new Promise<void>(resolve => { release = resolve; }));
  const second = activity.run({ ...scope, companionId: 'bob' }, 'tab1', 'observe', undefined, () => new Promise(() => undefined));
  const rejected = expect(second).rejects.toThrow('停止');
  await Promise.resolve();
  expect(activity.state().activities.map(item => item.companionId)).toEqual(['alice', 'bob']);
  release(); await first;
  expect(activity.state().activities.map(item => item.companionId)).toEqual(['bob']);
  activity.pause(true, 'tab1'); await rejected;
  expect(activity.state().activities).toEqual([]);
  await expect(activity.run(scope, 'tab1', 'read', undefined, async () => null)).rejects.toThrow('暂停');
  activity.pause(false, 'tab1');
  await expect(activity.run(scope, 'tab1', 'read', undefined, async () => { throw Error('page failed'); })).rejects.toThrow('page failed');
  expect(activity.state().activities).toEqual([]);
});

it('cancels calls on parent abort and global pause, without a durable viewing state', async () => {
  const activity = new BrowserCompanionActivity(() => undefined), controller = new AbortController();
  const pending = activity.run(scope, 'tab1', 'read', controller.signal, () => new Promise(() => undefined));
  controller.abort(Error('cancelled')); await expect(pending).rejects.toThrow('cancelled');
  expect(activity.busy('tab1')).toBe(false);
  activity.pause(true);
  expect(() => activity.assertAllowed()).toThrow('暂停');
  activity.pause(false);
  await expect(activity.run(scope, 'tab2', 'read', undefined, async () => 'actual page')).resolves.toBe('actual page');
  expect(activity.state().activities).toEqual([]);
  expect(new BrowserCompanionActivity(() => undefined).state()).toEqual({ paused: false, pausedTabIds: [], activities: [] });
});

it('keeps separate last focus per companion and chat, and forgets on pause, close or detach', async () => {
  const activity = new BrowserCompanionActivity(() => undefined);
  const alice = { ...scope, eventId: 'turn1' }, bob = { ...scope, companionId: 'bob', eventId: 'turn2' };
  const another = { ...alice, conversationId: 'other' };
  await activity.run(alice, 'one', 'read', undefined, async () => null);
  await activity.run(bob, 'one', 'read', undefined, async () => null);
  await activity.run(another, 'two', 'read', undefined, async () => null);
  activity.release({ conversationId: 'room', eventId: 'turn1' });
  expect(activity.state().focuses?.map(item => item.active)).toEqual([false, true, true]);
  expect(activity.focused(alice)).toBe('one');
  expect(activity.focused(another)).toBe('two');
  const next = { ...alice, eventId: 'turn3' };
  await activity.run(next, 'three', 'tab', undefined, async () => null);
  activity.release({ conversationId: 'room', eventId: 'turn1' });
  expect(activity.state().focuses?.at(-1)).toMatchObject({ tabId: 'three', active: true });
  expect(activity.focused(bob)).toBe('one');
  activity.pause(true, 'one'); expect(activity.focused(bob)).toBeUndefined();
  activity.forget('two'); expect(activity.focused(another)).toBeUndefined();
  activity.release({ conversationId: 'room' }); expect(activity.focused(alice)).toBeUndefined();
});

it('revokes a stopped companion across rooms without disturbing another viewer', async () => {
  const activity = new BrowserCompanionActivity(() => undefined);
  const alice = { ...scope, eventId: 'live' }, bob = { ...scope, companionId: 'bob', eventId: 'other' };
  await activity.run({ ...alice, conversationId: 'other' }, 'two', 'read', undefined, async () => null);
  await activity.run(bob, 'one', 'read', undefined, async () => null);
  const pending = activity.run(alice, 'one', 'wait', undefined, () => new Promise(() => undefined));
  await Promise.resolve();
  activity.release({ companionId: alice.companionId });
  await expect(pending).rejects.toThrow('浏览已结束');
  expect(activity.state().activities).toEqual([]);
  expect(activity.state().focuses).toEqual([expect.objectContaining({ companionId: 'bob', active: true })]);
});

it('binds browser separately from DSH and rejects ambiguous or executable page input', () => {
  const input = { action: 'read', tabId: 'real-tab' };
  expect(companionBrowserArgumentsSchema.safeParse(input).success).toBe(true);
  for (const args of [{ action: 'read' }, { action: 'open', url: 'javascript:alert(1)' },
    { action: 'open', url: 'https://user:password@example.com' }, { action: 'evaluate', tabId: 'a', code: 'document.cookie' },
    { action: 'download', id: 'a', operation: 'open' }, { action: 'zoom', tabId: 'a', factor: 20 },
    { action: 'screenshot', tabId: 'a', path: 'C:/arbitrary.png' }]) expect(companionBrowserArgumentsSchema.safeParse(args).success).toBe(false);
});
