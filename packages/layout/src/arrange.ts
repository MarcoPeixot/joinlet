import { GROUP_PADDING, defaultSize, own, visualBox } from '@strukt/core';
import type { DiagramModel, ID, LayoutState, NodeBox } from '@strukt/core';

const GAP = 40;
/** Past these the full layout (ELK) takes seconds to minutes and gigabytes. Connections weigh as much as nodes. */
export const fitsFullLayout = (model: DiagramModel): boolean =>
  model.order.length <= 500 && model.edges.length <= Math.min(1000, Math.max(200, 2 * model.order.length));
/** Whether placing `count` elements next to their neighbors is cheap whatever the diagram looks like. */
export const fitsNear = (model: DiagramModel, count: number): boolean => model.order.length <= 300 && count <= 50;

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

/**
 * The arrangement of what has no position, wherever a diagram is opened (app, room host, MCP): a grid, below what has
 * one, linear in the size of the diagram whatever its shape. Deterministic, so everyone arrives at the same picture.
 * The full layout is only what "Reorganizar" asks for.
 */
export function arrangeSimple(model: DiagramModel, layout: LayoutState): Record<ID, NodeBox> {
  const missing = unplaced(model, layout);
  if (!missing.length) return {};
  let left = Infinity, bottom = -Infinity;
  for (const id of model.order) {
    const box = own(layout.nodes, id);
    if (!box) continue;
    left = Math.min(left, box.x);
    bottom = Math.max(bottom, box.y + (box.h ?? defaultSize(model.elements[id]!).h));
  }
  // shortcut: a group with both placed and missing members stretches down to them; lay the group out if that matters.
  return grid(model, missing, bottom === -Infinity ? { x: 0, y: 0 } : { x: left, y: bottom + GAP * 3 });
}
