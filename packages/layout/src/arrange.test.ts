import { applyOps, emptyModel, intersects, visualBox } from '@strukt/core';
import type { DiagramModel, DiagramOp, LayoutState } from '@strukt/core';
import { describe, expect, it } from 'vitest';
import { arrangeMissing, unplaced } from './arrange';
import { positionedRects } from './place';

function diagram(count: number): DiagramModel {
  const ops: DiagramOp[] = [{ op: 'add_group', id: 'G0' }, { op: 'add_group', id: 'G1' }];
  for (let i = 0; i < count; i++) ops.push({ op: 'add_node', id: `n${i}`, ...(i % 3 < 2 ? { parentId: `G${i % 3}` } : {}), ...(i % 5 ? {} : { icon: 'server' }) });
  for (let i = 7; i < count; i++) ops.push({ op: 'connect', from: `n${i % 7}`, to: `n${i}` });
  const result = applyOps(emptyModel(), ops);
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function overlapping(model: DiagramModel, layout: LayoutState): number {
  const boxes = Object.entries(positionedRects(model, layout)).filter(([id]) => model.elements[id]!.kind === 'node').map(([id, rect]) => visualBox(model.elements[id]!, rect));
  let pairs = 0;
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (intersects(boxes[i]!, boxes[j]!)) pairs++;
  return pairs;
}

describe('arrangeMissing', () => {
  it('puts a diagram past the full layout limit in a grid without overlaps, quickly', async () => {
    const model = diagram(2000), started = performance.now();
    const nodes = await arrangeMissing(model, { nodes: {}, edges: {} });
    expect(performance.now() - started).toBeLessThan(5000);
    expect(unplaced(model, { nodes, edges: {} })).toEqual([]);
    expect(overlapping(model, { nodes, edges: {} })).toBe(0);
  });

  for (const missing of [20, 400]) it(`places ${missing} missing of 500 without overlaps and without moving the rest`, async () => {
    const model = diagram(500);
    const all = await arrangeMissing(model, { nodes: {}, edges: {} });
    const kept = Object.fromEntries(Object.entries(all).filter(([id]) => Number(id.slice(1)) >= missing));
    const added = await arrangeMissing(model, { nodes: kept, edges: {} });
    expect(Object.keys(added).filter((id) => id in kept)).toEqual([]);
    const layout = { nodes: { ...kept, ...added }, edges: {} };
    expect(unplaced(model, layout)).toEqual([]);
    expect(overlapping(model, layout)).toBe(0);
  });
});
