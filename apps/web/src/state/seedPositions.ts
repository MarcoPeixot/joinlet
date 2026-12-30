import { own } from '@strukt/core';
import type { LayoutState } from '@strukt/core';
import { ARRANGE_FULL_LIMIT, arrangeMissing, unplaced } from '@strukt/layout';
import { showToast } from '../ui/uiStore';
import type { DiagramStore } from './diagramStore';

/** Filled-in positions → the ones the diagram was opened with. They are shown, not yet anyone's edit. */
const seededFrom = new WeakMap<LayoutState['nodes'], LayoutState['nodes']>();

/** True for the change this module makes: nothing to save or to send to a shared room. */
export const isSeeding = (before: LayoutState['nodes'], after: LayoutState['nodes']) => seededFrom.get(after) === before;

/**
 * A diagram written without positions (by an agent or another tool) is shown laid out: all of it when nothing has a
 * position, otherwise only what is missing. Positions that exist never move, and neither does what was already on
 * screen when the diagram (named by `key`) is read again from disk. A shared room arrives already arranged by its host.
 */
export function seedPositions(store: DiagramStore, onArranged: () => void, key: () => string = () => ''): () => void {
  const shown = new Map<string, LayoutState['nodes']>();
  const fill = async (): Promise<void> => {
    // The workspace names the diagram right after loading it.
    await null;
    const { model, layout, pending } = store.getState();
    if (pending) return;
    const name = key();
    const missing = unplaced(model, layout);
    if (!missing.length) {
      shown.set(name, layout.nodes);
      return;
    }
    const before = shown.get(name) ?? {};
    const known = { ...Object.fromEntries(missing.flatMap((id) => (own(before, id) ? [[id, before[id]!]] : []))), ...layout.nodes };
    const rest = unplaced(model, { ...layout, nodes: known });
    if (rest.length > ARRANGE_FULL_LIMIT) {
      showToast('Diagrama grande: arrumando em uma grade simples…');
      // Lets the notice paint before the work starts.
      await new Promise((done) => setTimeout(done, 30));
    }
    const fresh = rest.length === unplaced(model, { nodes: {}, edges: {} }).length;
    const positions = rest.length ? await arrangeMissing(model, { ...layout, nodes: known }) : {};
    const now = store.getState();
    // Changed meanwhile: that change runs this again.
    if (now.model !== model || now.layout.nodes !== layout.nodes || now.pending) return;
    const nodes = { ...positions, ...known };
    seededFrom.set(nodes, layout.nodes);
    shown.set(name, nodes);
    store.setState({ layout: { ...now.layout, nodes } });
    if (fresh) onArranged();
  };
  void fill();
  return store.subscribe((state, previous) => {
    if (state.model !== previous.model || state.layout.nodes !== previous.layout.nodes || previous.pending && !state.pending) void fill();
  });
}
