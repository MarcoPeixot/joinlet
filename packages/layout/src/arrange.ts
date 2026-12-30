import { own, visualBox, defaultSize, intersects } from '@strukt/core';
import type { DiagramModel, ID, LayoutState, NodeBox } from '@strukt/core';
import { autoLayout } from './elk';
import { placeNew, positionedRects } from './place';
import { arrangeSimple, unplaced } from './simple';

/** Past this the full layout takes seconds to minutes and gigabytes: the simple arrangement instead. */
const FULL_NODES = 500, FULL_EDGES = 1000;
/** Placing next to neighbors is quadratic: only for small diagrams. */
const NEAR_NODES = 300, NEAR_MISSING = 50;

/** Connections weigh as much as nodes: a dense diagram is slow long before it is large. */
export const fitsFullLayout = (model: DiagramModel): boolean =>
  model.order.length <= FULL_NODES && model.edges.length <= Math.min(FULL_EDGES, Math.max(200, 2 * model.order.length));

/** Whether placing `count` elements next to their neighbors is cheap enough whatever the diagram looks like. */
export const fitsNear = (model: DiagramModel, count: number): boolean => model.order.length <= NEAR_NODES && count <= NEAR_MISSING;

/** Next to their neighbors, or nothing when that would cover a node. */
function near(model: DiagramModel, layout: LayoutState, ids: readonly ID[]): Record<ID, NodeBox> | null {
  const placed = placeNew(model, layout, ids, model.style.direction);
  const box = (id: ID, at: NodeBox) => visualBox(model.elements[id]!, { ...defaultSize(model.elements[id]!), ...at });
  const occupied = Object.entries(positionedRects(model, layout)).filter(([id]) => model.elements[id]!.kind === 'node').map(([id, rect]) => visualBox(model.elements[id]!, rect));
  for (const [id, at] of Object.entries(placed)) {
    const next = box(id, at);
    if (occupied.some((other) => intersects(other, next))) return null;
    occupied.push(next);
  }
  return placed;
}

/**
 * The full arrangement, for the person's own browser: positions for what has none, and only for that. The whole
 * layout when nothing has a position, next to the neighbors when little is missing, otherwise `arrangeSimple`
 * (which is all a shared room's host ever computes).
 */
export async function arrangeMissing(model: DiagramModel, layout: LayoutState): Promise<Record<ID, NodeBox>> {
  const missing = unplaced(model, layout);
  if (!missing.length) return {};
  const fresh = missing.length === unplaced(model, { nodes: {}, edges: {} }).length;
  if (fresh && fitsFullLayout(model)) {
    try {
      const all = await autoLayout(model);
      return Object.fromEntries(Object.entries(all).filter(([id]) => !own(layout.nodes, id)));
    } catch { /* The simple one below. */ }
  }
  const close = !fresh && fitsNear(model, missing.length) ? near(model, layout, missing) : null;
  return close ?? arrangeSimple(model, layout);
}
