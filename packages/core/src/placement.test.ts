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
});
