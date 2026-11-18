import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FakeClock } from './clock';
import { numRuns } from './testing';

describe('FakeClock', () => {
  it('starts at the given time and only moves on advance', () => {
    const c = new FakeClock(5);
    expect(c.now()).toBe(5);
    c.advance(10);
    expect(c.now()).toBe(15);
  });

  it('fires due callbacks in order and leaves later ones pending', () => {
    const c = new FakeClock();
    const log: string[] = [];
    c.schedule(20, () => log.push('b'));
    c.schedule(10, () => log.push('a'));
    c.schedule(100, () => log.push('late'));
    c.advance(25);
    expect(log).toEqual(['a', 'b']);
    expect(c.pending).toBe(1);
  });

  it('does not fire cancelled callbacks', () => {
    const c = new FakeClock();
    let fired = false;
    const h = c.schedule(10, () => (fired = true));
    c.cancel(h);
    c.advance(50);
    expect(fired).toBe(false);
  });

  it('fires callbacks scheduled during advance when they fall in the window', () => {
    const c = new FakeClock();
    const seen: number[] = [];
    c.schedule(10, () => {
      seen.push(c.now());
      c.schedule(5, () => seen.push(c.now()));
    });
    c.advance(20);
    expect(seen).toEqual([10, 15]);
    expect(c.now()).toBe(20);
  });

  it('fires every callback in non-decreasing due order (property)', () => {
    fc.assert(
      fc.property(fc.array(fc.nat(1000), { maxLength: 30 }), (delays) => {
        const c = new FakeClock();
        const fired: number[] = [];
        for (const d of delays) c.schedule(d, () => fired.push(c.now()));
        c.advance(1000);
        expect(fired).toHaveLength(delays.length);
        expect(fired).toEqual([...fired].sort((x, y) => x - y));
      }),
      { numRuns },
    );
  });
});
