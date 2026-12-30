import { own } from '@strukt/core';
import type { DiagramModel, ID, LayoutState } from '@strukt/core';
import { autoLayout, placeNew } from '@strukt/layout';
import type { DiagramStore } from './diagramStore';

/** Filled-in positions → the ones the diagram was opened with. They are shown, not yet anyone's edit. */
const seededFrom = new WeakMap<LayoutState['nodes'], LayoutState['nodes']>();

/** True for the change this module makes: nothing to save or to send to a shared room. */
export const isSeeding = (before: LayoutState['nodes'], after: LayoutState['nodes']) => seededFrom.get(after) === before;

/** What the files or the room hold, so the first edit after a fill publishes every position along with it. */
export const unseeded = (nodes: LayoutState['nodes']) => seededFrom.get(nodes) ?? nodes;

/** Nodes (and empty groups) with no box; a group with children takes its size from them. */
export function unplaced(model: DiagramModel, layout: LayoutState): ID[] {
  const parents = new Set(model.order.map((id) => model.elements[id]?.parentId));
  return model.order.filter((id) => !own(layout.nodes, id) && (model.elements[id]?.kind === 'node' || !parents.has(id)));
}

/**
 * A diagram written without positions (by an agent or another tool) is shown laid out: all of it when nothing has a
 * position, otherwise only what is missing, next to its neighbors. Positions that exist never move.
 */
export function seedPositions(store: DiagramStore, onArranged: () => void): () => void {
  const fill = async (): Promise<void> => {
    const { model, layout, pending } = store.getState();
    if (pending) return;
    const missing = unplaced(model, layout);
    if (!missing.length) return;
    const fresh = missing.length === unplaced(model, { nodes: {}, edges: {} }).length;
    const place = () => placeNew(model, layout, missing, model.style.direction);
    const positions = fresh ? await autoLayout(model).catch(place) : place();
    const now = store.getState();
    // Changed meanwhile: that change runs this again.
    if (now.model !== model || now.layout.nodes !== layout.nodes || now.pending) return;
    const nodes = { ...positions, ...layout.nodes };
    seededFrom.set(nodes, layout.nodes);
    store.setState({ layout: { ...now.layout, nodes } });
    if (fresh) onArranged();
  };
  void fill();
  return store.subscribe((state, previous) => {
    if (state.model !== previous.model || state.layout.nodes !== previous.layout.nodes || previous.pending && !state.pending) void fill();
  });
}
