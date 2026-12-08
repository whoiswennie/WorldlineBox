import { expect, it } from 'vitest';
import { DailyPresenceReturn } from '../../src/main/companion-bot/presence-return';

it('greets once after a long absence, and consumes a return during conversation silently', () => {
  const presence = new DailyPresenceReturn();
  expect(presence.update(0, false, 0)).toBeUndefined();
  presence.away(100);
  expect(presence.update(600, false, 600_100)).toBeUndefined();
  expect(presence.update(0, false, 600_200)).toBe(600_200);
  expect(presence.update(1, false, 601_200)).toBe(600_200);
  expect(presence.update(3, false, 620_200)).toBeUndefined();
  presence.away(700_000);
  expect(presence.update(0, false, 1_400_000)).toBeUndefined();
  presence.away(4_200_200);
  expect(presence.update(0, true, 5_000_000)).toBeUndefined();
  expect(presence.update(0, false, 5_000_100)).toBeUndefined();
  expect(presence.update(800, false, 7_000_000)).toBeUndefined();
  expect(presence.update(0, false, 7_001_000)).toBe(7_001_000);
});
