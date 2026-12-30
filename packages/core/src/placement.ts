import type { Rect, Size } from './geometry';
import type { Direction } from './model';

export function nextPosition(source: Rect, dir: Direction, size: Size, gap = 80): { x: number; y: number } {
  const cx = source.x + source.w / 2;
  const cy = source.y + source.h / 2;
  switch (dir) {
    case 'right':
      return { x: source.x + source.w + gap, y: cy - size.h / 2 };
    case 'left':
      return { x: source.x - gap - size.w, y: cy - size.h / 2 };
    case 'down':
      return { x: cx - size.w / 2, y: source.y + source.h + gap };
    case 'up':
      return { x: cx - size.w / 2, y: source.y - gap - size.h };
  }
}

export function intersects(a: Rect, b: Rect, margin = 0): boolean {
  return a.x < b.x + b.w + margin && b.x < a.x + a.w + margin && a.y < b.y + b.h + margin && b.y < a.y + a.h + margin;
}

export function findFreeSpot(
  pos: { x: number; y: number },
  size: Size,
  dir: Direction,
  occupied: readonly Rect[],
  step = 24,
): { x: number; y: number } {
  let spot = { ...pos };
  for (let i = 0; i < 50; i++) {
    const candidate = { ...spot, ...size };
    if (!occupied.some((other) => intersects(other, candidate, 12))) return spot;
    spot = dir === 'right' || dir === 'left' ? { x: spot.x, y: spot.y + size.h + step } : { x: spot.x + size.w + step, y: spot.y };
  }
  return spot;
}

/**
 * The free spot closest to `pos` in any direction: rings of a grid one box (plus `gap`) wide, the nearest cell of a
 * ring first. Unlike `findFreeSpot`, which only slides one way, this keeps a new element near where it was asked for.
 */
export function nearestFreeSpot(pos: { x: number; y: number }, size: Size, occupied: readonly Rect[], gap = 24): { x: number; y: number } {
  const stepX = size.w + gap, stepY = size.h + gap;
  for (let ring = 0; ring <= 40; ring++) {
    const spots: { x: number; y: number; far: number }[] = [];
    for (let i = -ring; i <= ring; i++) for (let j = -ring; j <= ring; j++) {
      if (Math.max(Math.abs(i), Math.abs(j)) === ring) spots.push({ x: pos.x + i * stepX, y: pos.y + j * stepY, far: (i * stepX) ** 2 + (j * stepY) ** 2 });
    }
    spots.sort((a, b) => a.far - b.far);
    const free = spots.find((spot) => !occupied.some((other) => intersects(other, { ...spot, ...size }, 12)));
    if (free) return { x: free.x, y: free.y };
  }
  // Nothing free for thousands of pixels around: below everything, which is free by construction.
  return { x: pos.x, y: Math.max(...occupied.map((other) => other.y + other.h)) + gap };
}
