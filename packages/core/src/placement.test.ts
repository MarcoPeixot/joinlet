import { describe, expect, it } from 'vitest';
import { intersects, nearestFreeSpot } from './placement';

describe('nearestFreeSpot', () => {
  const size = { w: 160, h: 64 };

  it('keeps the asked spot when it is free', () => {
    expect(nearestFreeSpot({ x: 5, y: 7 }, size, [])).toEqual({ x: 5, y: 7 });
  });

  it('fills around a taken spot, staying close and never overlapping', () => {
    const taken = [{ x: 0, y: 0, ...size }];
    for (let i = 0; i < 8; i++) {
      const spot = nearestFreeSpot({ x: 0, y: 0 }, size, taken);
      expect(taken.some((other) => intersects(other, { ...spot, ...size }))).toBe(false);
      expect(Math.abs(spot.x)).toBeLessThanOrEqual(184);
      expect(Math.abs(spot.y)).toBeLessThanOrEqual(176);
      taken.push({ ...spot, ...size });
    }
  });

  it('gives up searching after a while and goes below everything, quickly', () => {
    const wall = { x: -1e6, y: -1e6, w: 2e6, h: 2e6 };
    const started = performance.now();
    expect(nearestFreeSpot({ x: 0, y: 0 }, { w: 160, h: 64 }, [wall])).toEqual({ x: 0, y: 1e6 + 24 });
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
