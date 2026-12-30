import { ITEM_LIST, parseManifest, printManifest } from '@strukt/workspace';
import type { ItemEntry, ItemListKey, Manifest } from '@strukt/workspace';

const same = (a: ItemEntry | undefined, b: ItemEntry | undefined) => a?.title === b?.title && a?.folder === b?.folder;

/**
 * One list, three ways: `base` is what this guest last read or wrote, `mine` what it wants to save, `theirs` what the
 * host has now. An item added on either side stays; an item removed on either side goes; a rename or move comes from
 * whoever made it (mine when both did). The order is the host's, then what only this guest added.
 */
function mergeItems(base: readonly ItemEntry[], mine: readonly ItemEntry[], theirs: readonly ItemEntry[]): ItemEntry[] {
  const [inBase, inMine, inTheirs] = [base, mine, theirs].map((list) => new Map(list.map((item) => [item.slug, item]))) as [Map<string, ItemEntry>, Map<string, ItemEntry>, Map<string, ItemEntry>];
  const entry = (slug: string): ItemEntry => {
    const [b, m, t] = [inBase.get(slug), inMine.get(slug), inTheirs.get(slug)];
    if (!m) return t!;
    if (!t) return m;
    return !b || !same(m, b) ? m : t;
  };
  const kept = (slug: string) => {
    if (!inBase.has(slug)) return true; // added by whoever has it
    return inMine.has(slug) && inTheirs.has(slug); // known before: removing it on either side removes it
  };
  const order = [...theirs.map((item) => item.slug), ...mine.map((item) => item.slug).filter((slug) => !inTheirs.has(slug))];
  return order.filter((slug, index) => order.indexOf(slug) === index && kept(slug)).map(entry);
}

function mergeFolders(base: readonly string[], mine: readonly string[], theirs: readonly string[]): string[] {
  const removed = new Set([...base.filter((path) => !theirs.includes(path)), ...base.filter((path) => !mine.includes(path))]);
  return [...new Set([...theirs, ...mine])].filter((path) => !removed.has(path)).sort();
}

/** Three-way merge of two guests' manifests (see `mergeItems`); with no `base` nothing can have been removed. */
export function mergeManifests(base: Manifest | null, mine: Manifest, theirs: Manifest): Manifest {
  const merged: Manifest = {
    version: Math.max(mine.version, theirs.version),
    name: base && mine.name === base.name ? theirs.name : mine.name,
    diagrams: [], docs: [], sketches: [],
  };
  for (const key of ['description', 'logo'] as const) {
    const value = base && mine[key] === base[key] ? theirs[key] : mine[key];
    if (value !== undefined) merged[key] = value;
  }
  const folders: NonNullable<Manifest['folders']> = {};
  for (const key of Object.values(ITEM_LIST) as ItemListKey[]) {
    merged[key] = mergeItems(base?.[key] ?? [], mine[key], theirs[key]);
    const paths = mergeFolders(base?.folders?.[key] ?? [], mine.folders?.[key] ?? [], theirs.folders?.[key] ?? []);
    if (paths.length) folders[key] = paths;
  }
  if (Object.keys(folders).length) merged.folders = folders;
  return merged;
}

const parsed = (text: string | null): Manifest | null => {
  if (text === null) return null;
  try { return parseManifest(text).manifest; } catch { return null; }
};

/** `mergeManifests` over file texts, printed canonically; when `theirs` (or `mine`) is not a manifest, `mine` is kept as it is. */
export function mergeManifestTexts(base: string | null, mine: string, theirs: string): string {
  const [own, other] = [parsed(mine), parsed(theirs)];
  if (!own || !other) return mine;
  return printManifest(mergeManifests(parsed(base), own, other));
}

/**
 * `base` without the items `theirs` no longer lists. Once a tab has taken a removal, the item coming back (an undo) has
 * to read as new: against the older base it looks removed by this tab, and the next write would drop it again.
 */
export function forgetRemoved(base: string, theirs: string): string {
  const [old, now] = [parsed(base), parsed(theirs)];
  if (!old || !now) return base;
  for (const key of Object.values(ITEM_LIST) as ItemListKey[]) {
    const listed = new Set(now[key].map((item) => item.slug));
    old[key] = old[key].filter((item) => listed.has(item.slug));
  }
  return printManifest(old);
}

type Json = unknown;
const isRecord = (value: Json): value is Record<string, Json> => !!value && typeof value === 'object' && !Array.isArray(value);
const withIds = (value: Json): value is { id: string }[] => Array.isArray(value) && value.every((item) => isRecord(item) && typeof item.id === 'string');

const equal = (a: Json, b: Json) => JSON.stringify(a) === JSON.stringify(b);
/** Text, and lists without ids, have no safe winner: throwing keeps both versions (theirs stored, mine on screen). */
const conflict = (): never => { throw new Error('conflict'); };

/**
 * Three ways over any JSON: objects by key, lists of `{id}` by id, anything else from whoever changed it. When both
 * did, numbers and flags take mine; text and other lists are a conflict, as is removing what the other side changed.
 */
function mergeJson(base: Json, mine: Json, theirs: Json): Json {
  if (equal(mine, base)) return theirs;
  if (equal(theirs, base) || equal(mine, theirs)) return mine;
  if (withIds(mine) && withIds(theirs)) {
    const byId = (list: Json) => Object.fromEntries((withIds(list) ? list : []).map((item) => [item.id, item]));
    return Object.values(mergeJson(byId(base), byId(mine), byId(theirs)) as Record<string, Json>);
  }
  if (!isRecord(mine) || !isRecord(theirs)) return typeof mine === 'number' || typeof mine === 'boolean' ? mine : conflict();
  const before = isRecord(base) ? base : {};
  const merged = [...new Set([...Object.keys(theirs), ...Object.keys(mine)])].flatMap((key): [string, Json][] => {
    const [b, m, t] = [before, mine, theirs].map((side) => Object.hasOwn(side, key) ? side[key] : undefined);
    // Absent on one side: removed there if it existed before (and the other left it alone), added by the other if not.
    const kept = m ?? t;
    const value = m !== undefined && t !== undefined ? mergeJson(b, m, t) : b === undefined ? kept : kept === undefined || equal(kept, b) ? undefined : conflict();
    return value === undefined ? [] : [[key, value]];
  });
  return Object.fromEntries(merged);
}

/** A note both sides rewrote: theirs stays in it, and mine goes into a copy beside it. */
export interface NoteCopy { id: string; copy: string }

/** `mergeJsonTexts` for `board.json`, where the same note rewritten by two people is not a conflict (see `NoteCopy`). */
export function mergeBoardTexts(base: string | null, mine: string, theirs: string): { text: string; copies: NoteCopy[] } | null {
  type Card = { id: string; kind?: string; text?: string; x: number; y: number };
  const copies: NoteCopy[] = [];
  let own = mine;
  try {
    const [before, board, other] = [base ?? '{}', mine, theirs].map((text) => JSON.parse(text) as { cards?: Card[] });
    const byId = (cards: Card[] = []) => new Map(cards.map((card) => [card.id, card]));
    const [old, host] = [byId(before!.cards), byId(other!.cards)];
    for (const card of [...board!.cards ?? []]) {
      const [was, now] = [old.get(card.id), host.get(card.id)];
      if (card.kind !== 'note' || !was || !now || card.text === was.text || now.text === was.text || card.text === now.text) continue;
      const copy = `n-${crypto.randomUUID().slice(0, 8)}`;
      board!.cards!.push({ ...card, id: copy, x: card.x + 24, y: card.y + 24 });
      card.text = was.text;
      copies.push({ id: card.id, copy });
    }
    if (copies.length) own = JSON.stringify(board);
  } catch { /* not a board: left to the general merge */ }
  const text = mergeJsonTexts(base, own, theirs);
  return text === null ? null : { text, copies };
}

/** `mergeJson` over file texts; `null` when there is nothing safe to write. */
export function mergeJsonTexts(base: string | null, mine: string, theirs: string): string | null {
  if (mine === base || mine === theirs) return theirs;
  try {
    return JSON.stringify(mergeJson(base === null ? {} : JSON.parse(base), JSON.parse(mine), JSON.parse(theirs)), null, 2) + '\n';
  } catch { return null; }
}
