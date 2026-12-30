import { GROUP_PADDING, defaultSize, nearestFreeSpot, own, unionRect, visualBox } from '@strukt/core';
import type { DiagramModel, ID, LayoutState, NodeBox, Rect } from '@strukt/core';
import { autoLayout } from './elk';
import { placeNew, positionedRects } from './place';

/** Past this many nodes the full layout takes minutes: a grid instead. */
export const ARRANGE_FULL_LIMIT = 500;
/** Placing one by one next to neighbors is quadratic: past this many missing, the grid too. */
const NEAR_LIMIT = 50;
const GAP = 40;

/** Nodes (and empty groups) with no box; a group with children takes its size from them. */
export function unplaced(model: DiagramModel, layout: LayoutState): ID[] {
  const parents = new Set(model.order.map((id) => model.elements[id]?.parentId));
  return model.order.filter((id) => !own(layout.nodes, id) && (model.elements[id]?.kind === 'node' || !parents.has(id)));
}

/** Rows of a square grid, group by group, so nothing covers anything else by construction. Linear in the size. */
function grid(model: DiagramModel, ids: readonly ID[], origin: { x: number; y: number }): Record<ID, NodeBox> {
  const wanted = new Set(ids);
  const children = new Map<ID | undefined, ID[]>();
  for (const id of model.order) {
    const parent = model.elements[id]!.parentId;
    const list = children.get(parent);
    if (list) list.push(id); else children.set(parent, [id]);
  }
  type Block = { w: number; h: number; put(x: number, y: number): void };
  const positions: Record<ID, NodeBox> = {};
  const block = (id: ID): Block | null => {
    const element = model.elements[id]!;
    if (element.kind === 'group' && children.has(id)) {
      const inner = level(id);
      return inner && {
        w: inner.w + GROUP_PADDING.left + GROUP_PADDING.right,
        h: inner.h + GROUP_PADDING.top + GROUP_PADDING.bottom,
        put: (x, y) => inner.put(x + GROUP_PADDING.left, y + GROUP_PADDING.top),
      };
    }
    if (!wanted.has(id)) return null;
    const box = visualBox(element, { x: 0, y: 0, ...defaultSize(element) });
    return { w: box.w, h: box.h, put: (x, y) => { positions[id] = { x: Math.round(x - box.x), y: Math.round(y - box.y) }; } };
  };
  const level = (parent: ID | undefined): Block | null => {
    const blocks = (children.get(parent) ?? []).map(block).filter((item): item is Block => item !== null);
    if (!blocks.length) return null;
    const columns = Math.ceil(Math.sqrt(blocks.length));
    const spots: { item: Block; x: number; y: number }[] = [];
    let x = 0, y = 0, row = 0, width = 0;
    for (const [index, item] of blocks.entries()) {
      if (index && index % columns === 0) { x = 0; y += row + GAP; row = 0; }
      spots.push({ item, x, y });
      width = Math.max(width, x + item.w);
      row = Math.max(row, item.h);
      x += item.w + GAP;
    }
    return { w: width, h: y + row, put: (left, top) => { for (const spot of spots) spot.item.put(left + spot.x, top + spot.y); } };
  };
  level(undefined)?.put(origin.x, origin.y);
  return positions;
}

/** Next to their neighbors, then off any node they would cover. */
function near(model: DiagramModel, layout: LayoutState, ids: readonly ID[]): Record<ID, NodeBox> {
  const placed = placeNew(model, layout, ids, model.style.direction);
  const rects = positionedRects(model, layout);
  const occupied: Rect[] = Object.entries(rects)
    .filter(([id]) => model.elements[id]!.kind === 'node')
    .map(([id, rect]) => visualBox(model.elements[id]!, rect));
  for (const [id, box] of Object.entries(placed)) {
    const element = model.elements[id]!;
    const size = defaultSize(element);
    const visual = visualBox(element, { x: box.x, y: box.y, ...size });
    const spot = nearestFreeSpot(visual, visual, occupied);
    placed[id] = { x: Math.round(box.x + spot.x - visual.x), y: Math.round(box.y + spot.y - visual.y) };
    occupied.push({ ...spot, w: visual.w, h: visual.h });
  }
  return placed;
}

/**
 * Positions for what has none, and only for that: the full layout when nothing has a position, otherwise next to the
 * neighbors. Too much for either is put in a grid (below what is already placed). Deterministic, so the app and the
 * host of a shared room arrive at the same picture.
 */
export async function arrangeMissing(model: DiagramModel, layout: LayoutState): Promise<Record<ID, NodeBox>> {
  const missing = unplaced(model, layout);
  if (!missing.length) return {};
  const fresh = missing.length === unplaced(model, { nodes: {}, edges: {} }).length;
  if (fresh && missing.length <= ARRANGE_FULL_LIMIT) {
    try {
      const all = await autoLayout(model);
      return Object.fromEntries(Object.entries(all).filter(([id]) => !own(layout.nodes, id)));
    } catch { /* The grid below. */ }
  }
  if (!fresh && missing.length <= NEAR_LIMIT) return near(model, layout, missing);
  // shortcut: a group with both placed and missing members stretches down to them; lay the group out if that matters.
  const bounds = unionRect(Object.values(positionedRects(model, layout)));
  return grid(model, missing, bounds ? { x: bounds.x, y: bounds.y + bounds.h + GAP * 2 } : { x: 0, y: 0 });
}
