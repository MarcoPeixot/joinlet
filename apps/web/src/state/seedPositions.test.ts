import { createMemoryAdapter, newWorkspace } from '@strukt/workspace';
import { applyOps, computeRects, emptyLayout, emptyModel, intersects } from '@strukt/core';
import type { DiagramModel, DiagramOp, LayoutState } from '@strukt/core';
import { describe, expect, it, vi } from 'vitest';
import { arrangeSimple } from '@strukt/layout';
import { createWorkspace } from '../workspace/workspace';
import { uiStore } from '../ui/uiStore';
import { createDiagramStore } from './diagramStore';
import { isSeeding, seedPositions } from './seedPositions';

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

  it('keeps what was on screen when the diagram is read again with one more node', async () => {
    const { store, arranged } = await open({});
    const before = store.getState().layout.nodes;
    const next = applyOps(model, [{ op: 'add_node', id: 'E' }, { op: 'connect', from: 'E', to: 'A' }]);
    if (!next.ok) throw new Error(next.error.message);
    store.getState().load({ model: next.model, layout: emptyLayout() });
    await vi.waitFor(() => expect(store.getState().layout.nodes.E).toBeDefined(), { timeout: 4000 });
    const { E, ...rest } = store.getState().layout.nodes;
    expect(rest).toEqual(before);
    expect(arranged).toHaveBeenCalledOnce();
  });

  it('says it is arranging when the layout passes half a second', async () => {
    const layoutModule = await import('@strukt/layout');
    const spy = vi.spyOn(layoutModule, 'arrangeMissing').mockImplementation(() => new Promise((done) => setTimeout(() => done({}), 700)));
    const store = createDiagramStore();
    seedPositions(store, () => {});
    store.getState().load({ model, layout: emptyLayout() });
    await vi.waitFor(() => expect(uiStore.getState().toast).toMatch(/Arrumando/), { timeout: 2000 });
    spy.mockRestore();
  });

  it('gives a shared diagram the arrangement its host computes', async () => {
    const store = createDiagramStore();
    seedPositions(store, () => {}, () => 'room', () => true);
    store.getState().load({ model, layout: emptyLayout() });
    await vi.waitFor(() => expect(store.getState().layout.nodes).toEqual(arrangeSimple(model, emptyLayout())));
  });
});
