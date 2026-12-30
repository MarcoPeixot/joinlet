import { diagramStore } from '../state/appStore';
import { workspace } from '../workspace/appWorkspace';
import { readPlace, writePlace } from '../workspace/place';
import { collaborationSession } from '../workspace/boot';

/** Selects again what was selected in the open diagram before the reload, then remembers every change. */
export function keepSelection(): () => void {
  const name = () => {
    const { diagram, source } = workspace.store.getState();
    return diagram ? `selection:${collaborationSession()?.repo ?? source?.label}:${diagram}` : null;
  };
  const restore = () => {
    const key = name();
    const saved = key ? readPlace<{ nodes: string[]; edges: string[] }>(key) : null;
    const { model, select } = diagramStore.getState();
    if (saved) select({ nodes: saved.nodes.filter((id) => Object.hasOwn(model.elements, id)), edges: saved.edges.filter((id) => model.edges.some((edge) => edge.id === id)) });
  };
  restore();
  return diagramStore.subscribe((state, before) => {
    const key = name();
    if (key && state.selection !== before.selection) writePlace(key, state.selection);
  });
}
