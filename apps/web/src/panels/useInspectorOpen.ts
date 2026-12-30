import { useDiagram } from '../state/appStore';
import { DRAFT_LOCK } from '../state/locks';

/** Only with something to edit (or the AI draft's legend) does the Inspector show; otherwise the canvas stays clear. */
export function useInspectorOpen(): boolean {
  return useDiagram((s) => s.readOnly === DRAFT_LOCK || s.selection.nodes.length + s.selection.edges.length > 0);
}
