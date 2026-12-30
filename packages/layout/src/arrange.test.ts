import { applyOps, emptyModel, intersects, visualBox } from '@strukt/core';
import type { DiagramModel, DiagramOp, LayoutState } from '@strukt/core';
import { describe, expect, it } from 'vitest';
import { arrangeSimple, unplaced } from './arrange';
import { autoLayout } from './elk';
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

describe('arrangeSimple', () => {
  it('puts a large diagram in a grid without overlaps, quickly', () => {
    const model = diagram(2000), started = performance.now();
    const nodes = arrangeSimple(model, { nodes: {}, edges: {} });
    expect(performance.now() - started).toBeLessThan(5000);
    expect(unplaced(model, { nodes, edges: {} })).toEqual([]);
    expect(overlapping(model, { nodes, edges: {} })).toBe(0);
  });

  for (const missing of [20, 400]) it(`places ${missing} missing of 500 without overlaps and without moving the rest`, () => {
    const model = diagram(500);
    const all = arrangeSimple(model, { nodes: {}, edges: {} });
    const kept = Object.fromEntries(Object.entries(all).filter(([id]) => Number(id.slice(1)) >= missing));
    const added = arrangeSimple(model, { nodes: kept, edges: {} });
    expect(Object.keys(added).filter((id) => id in kept)).toEqual([]);
    const layout = { nodes: { ...kept, ...added }, edges: {} };
    expect(unplaced(model, layout)).toEqual([]);
    expect(overlapping(model, layout)).toBe(0);
  });

  // The three shapes that stopped the server: one huge node, and many connections.
  const dense = (count: number, edges: number) => {
    const model = emptyModel();
    for (let i = 0; i < count; i++) { model.elements[`n${i}`] = { kind: 'node', id: `n${i}` }; model.order.push(`n${i}`); }
    for (let i = 0; i < edges; i++) model.edges.push({ id: `e${i}`, from: `n${i % count}`, to: `n${(i * 7 + 1) % count}`, connector: '>' });
    return model;
  };
  const giant = (): [DiagramModel, LayoutState] => {
    const model = dense(2050, 0);
    const nodes: LayoutState['nodes'] = Object.fromEntries(model.order.slice(0, 2000).map((id, i) => [id, { x: 3e6 + i * 200, y: 3e6 }]));
    nodes.n1999 = { x: -1e6, y: -1e6, w: 2e6, h: 2e6 };
    nodes.n0 = { x: 0, y: 0 };
    for (let i = 2000; i < 2050; i++) model.edges.push({ id: `g${i}`, from: 'n0', to: `n${i}`, connector: '>' });
    return [model, { nodes, edges: {} }];
  };
  const cases: [string, () => [DiagramModel, LayoutState]][] = [
    ['a huge node', giant],
    ['200 nodes and 800 connections', () => [dense(200, 800), { nodes: {}, edges: {} }]],
    ['500 nodes and 2000 connections', () => [dense(500, 2000), { nodes: {}, edges: {} }]],
  ];
  for (const [name, make] of cases) it(`never spends long on ${name}`, () => {
    const [model, layout] = make(), started = performance.now();
    const nodes = arrangeSimple(model, layout);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(unplaced(model, { ...layout, nodes: { ...layout.nodes, ...nodes } })).toEqual([]);
  });
});

describe('the full layout of a diagram without connections', () => {
  it('is a block, not one long column', async () => {
    const model = emptyModel();
    for (let i = 0; i < 60; i++) { model.elements[`n${i}`] = { kind: 'node', id: `n${i}` }; model.order.push(`n${i}`); }
    const boxes = Object.values(await autoLayout(model));
    const span = (axis: 'x' | 'y') => Math.max(...boxes.map((box) => box[axis])) - Math.min(...boxes.map((box) => box[axis]));
    expect(span('y')).toBeLessThan(span('x') * 3);
  });
});
