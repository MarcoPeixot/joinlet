import { computeRects, emptyModel, own, unionRect } from '@strukt/core';
import type { Rect } from '@strukt/core';
import { autoLayout, unplaced } from '@strukt/layout';
import { parseLayout } from '@strukt/workspace';
import type { DiagramSnapshot } from '@strukt/workspace';
import { planTextEdit } from '../code/sync';
import { loadIcon } from '../diagram/icons/registry';
import { registerTranslations, uiText } from '../i18n';
import { postFiles } from './postVisit';

registerTranslations({
  'O diagrama deste link não existe ou está com defeito.': 'The diagram in this link does not exist or is damaged.',
});

/** The title the file brings, as outside text: one short line, no HTML, nothing invisible. Otherwise the name in the link. */
function titleOf(own: unknown, name: string): string {
  const title = typeof own === 'string' ? own.trim() : '';
  if (title && title.length <= 120 && !/[<>\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(title)) return title;
  const words = name.replaceAll('-', ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const late = (ms: number) => new Promise<null>((give) => { setTimeout(give, ms, null); });

/** An element with no size, or a drawing too far away for the browser to place or larger than a phone shows at the canvas's smallest zoom (0.1): it could open on nothing. */
function outOfSight(rects: Rect[]): boolean {
  const { x, y, w, h } = unionRect(rects)!;
  return Math.max(Math.abs(x), Math.abs(y)) > 1e6 || w > 3500 || h > 5500 || rects.some((rect) => rect.w <= 0 || rect.h <= 0);
}

/**
 * The diagram of a post, held to what the code panel accepts. It opens where the file of positions says; without one that
 * fits this diagram (every element placed and in sight, none it does not have), it is laid out here, which downloads the layout engine.
 */
export async function readPost(name: string): Promise<{ title: string; snapshot: DiagramSnapshot }> {
  const files = postFiles(name);
  let text: string;
  try { text = await files.diagram ?? ''; }
  catch { throw new Error(uiText('Não foi possível baixar o diagrama deste link. Abra o link de novo.')); }
  let ownTitle: unknown;
  try {
    const { title, ...diagram } = JSON.parse(text);
    [ownTitle, text] = [title, JSON.stringify(diagram)];
  } catch { /* Not JSON: the panel's parser refuses it below. */ }
  const plan = planTextEdit(emptyModel(), { nodes: {}, edges: {} }, text);
  if (plan.kind !== 'apply' || !plan.next.order.length) throw new Error(uiText('O diagrama deste link não existe ou está com defeito.'));
  const model = plan.next;
  // Asked for now, so that they arrive with the drawing and not after it.
  for (const id of model.order) { const { icon } = model.elements[id]!; if (icon) void loadIcon(icon).catch(() => {}); }
  // The two files were asked for together: positions this much later than the diagram are stuck on the way.
  let nodes = parseLayout(await Promise.race([files.positions, late(3000)]));
  if (unplaced(model, { nodes, edges: {} }).length || !Object.keys(nodes).every((id) => own(model.elements, id)) || outOfSight(Object.values(computeRects(model, { nodes, edges: {} })))) {
    // The engine is a download too: when it never comes, the diagram opens with the simple positions.
    nodes = await Promise.race([autoLayout(model), late(15_000)]).catch(() => null) ?? plan.positions;
  }
  return { title: titleOf(ownTitle, name), snapshot: { model, layout: { nodes, edges: {} } } };
}
