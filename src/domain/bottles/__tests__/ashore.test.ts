import { pickAshore } from '../ashore';

const now = new Date('2026-12-21T12:00:00Z');
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
const bottle = (id: string, age: number, opened: number | null = null) => ({
  id, createdAt: daysAgo(age), openedAt: opened === null ? null : daysAgo(opened),
});

describe('pickAshore', () => {
  test('nothing kept, nothing ashore', () => expect(pickAshore([], now, true)).toBeNull());
  test('a fresh bottle stays at sea, even on a heavy day', () => expect(pickAshore([bottle('a', 3)], now, true)).toBeNull());
  test('the oldest never opened comes first', () =>
    expect(pickAshore([bottle('a', 20), bottle('b', 40), bottle('c', 200, 100)], now, false)?.id).toBe('b'));
  test('one at a time on ordinary days', () => {
    const all = [bottle('a', 60, 5), bottle('b', 40)];
    expect(pickAshore(all, now, false)).toBeNull();
    expect(pickAshore(all, now, true)?.id).toBe('b');
  });
  test('an opened bottle may return after a long while', () => {
    expect(pickAshore([bottle('a', 200, 30)], now, true)).toBeNull();
    expect(pickAshore([bottle('a', 200, 95)], now, false)?.id).toBe('a');
  });
});
