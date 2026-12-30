import { createMemoryAdapter, newWorkspace } from '@strukt/workspace';
import { applyOps, computeRects, emptyLayout, emptyModel, intersects } from '@strukt/core';
import type { DiagramModel, DiagramOp, LayoutState } from '@strukt/core';
import { describe, expect, it, vi } from 'vitest';
import { createWorkspace } from '../workspace/workspace';
import { createDiagramStore } from './diagramStore';
import { isSeeding, seedPositions, unseeded } from './seedPositions';

function build(ops: DiagramOp[]): DiagramModel {
  const result = applyOps(emptyModel(), ops);
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}
const model = build([
  { op: 'add_group', id: 'G' },
  ...['A', 'B', 'C', 'D'].map((id): DiagramOp => ({ op: 'add_node', id, parentId: id < 'C' ? 'G' : undefined })),
  { op: 'connect', from: 'A', to: 'C' },
]);
const overlapping = (layout: LayoutState) => {
  const rects = computeRects(model, layout);
  return ['A', 'B', 'C', 'D'].flatMap((a, i, ids) => ids.slice(i + 1).filter((b) => intersects(rects[a]!, rects[b]!)).map((b) => a + b));
};
const open = async (nodes: LayoutState['nodes']) => {
  const store = createDiagramStore(), arranged = vi.fn();
  seedPositions(store, arranged);
  store.getState().load({ model, layout: { ...emptyLayout(), nodes } });
  await vi.waitFor(() => expect(Object.keys(store.getState().layout.nodes).sort()).toEqual(['A', 'B', 'C', 'D']), { timeout: 4000 });
  return { store, arranged };
};

describe('seedPositions', () => {
  it('lays out a diagram with no positions, without an undo step', async () => {
    const { store, arranged } = await open({});
    const { layout, past } = store.getState();
    expect(overlapping(layout)).toEqual([]);
    expect(past).toEqual([]);
    expect(arranged).toHaveBeenCalledOnce();
    const before = unseeded(layout.nodes);
    expect(before).toEqual({});
    expect(isSeeding(before, layout.nodes)).toBe(true);
  });

  it('places only what is missing and leaves the rest where it is', async () => {
    const { store, arranged } = await open({ A: { x: 40, y: 40 }, C: { x: 40, y: 40 } });
    const { nodes } = store.getState().layout;
    expect([nodes.A, nodes.C]).toEqual([{ x: 40, y: 40 }, { x: 40, y: 40 }]);
    expect(overlapping(store.getState().layout)).toEqual(['AC']);
    expect(arranged).not.toHaveBeenCalled();
  });

  it('writes nothing on open, and every position with the first edit', async () => {
    const store = createDiagramStore(), workspace = createWorkspace(store), adapter = createMemoryAdapter();
    seedPositions(store, () => {});
    await workspace.open(adapter, () => newWorkspace('W', { title: 'D', snapshot: { model, layout: emptyLayout() } }));
    const saved = () => Object.keys(JSON.parse(adapter.files.get('diagrams/d.layout.json')!).nodes).sort();
    await vi.waitFor(() => expect(Object.keys(store.getState().layout.nodes)).toHaveLength(4), { timeout: 4000 });
    await workspace.flush();
    expect(saved()).toEqual([]);
    store.getState().apply([{ op: 'add_node', id: 'E' }], { E: { x: 900, y: 900 } });
    await workspace.flush();
    expect(saved()).toEqual(['A', 'B', 'C', 'D', 'E']);
  });
});
