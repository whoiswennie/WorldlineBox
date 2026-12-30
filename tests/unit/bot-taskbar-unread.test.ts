import { describe, expect, it } from 'vitest';
import { companionUnreadBadgeImage, companionUnreadBadgeLabel, companionUnreadTotal } from '../../src/main/companion-bot/taskbar-unread';

describe('companion taskbar unread badge', () => {
  it('sums only positive integer room counts', () => {
    expect(companionUnreadTotal({ direct: 2, group: 3, empty: 0, invalid: -1, fractional: 1.5 })).toBe(5);
  });

  it('uses a compact label and clears the overlay for an empty inbox', () => {
    expect(companionUnreadBadgeLabel(4)).toBe('4');
    expect(companionUnreadBadgeLabel(120)).toBe('99+');
    expect(companionUnreadBadgeImage(0)).toBeNull();
  });
});
