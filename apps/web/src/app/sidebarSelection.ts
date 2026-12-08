import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';

/** VS Code-style multi-selection of sidebar items, keyed `kind:slug`. */
export interface Selection { keys: string[]; anchor: string | null }
export type SelectMode = 'one' | 'toggle' | 'range';

export const NO_SELECTION: Selection = { keys: [], anchor: null };
export const selectionStore = createStore<Selection>(() => NO_SELECTION);
export const useSelection = <T,>(pick: (selection: Selection) => T) => useStore(selectionStore, pick);

/** `order` is the visible rows top to bottom; `current` is the open item, which a first ⌘/⇧ click builds on. */
export function select(selection: Selection, key: string, order: string[], mode: SelectMode, current: string | null): Selection {
  if (mode === 'one') return { keys: [], anchor: key };
  if (mode === 'range') {
    const anchor = selection.anchor ?? current ?? key;
    const from = order.indexOf(anchor), to = order.indexOf(key);
    if (from < 0 || to < 0) return { keys: [key], anchor: key };
    return { keys: order.slice(Math.min(from, to), Math.max(from, to) + 1), anchor };
  }
  const base = selection.keys.length ? selection.keys : current && current !== key ? [current] : [];
  return { keys: base.includes(key) ? base.filter((other) => other !== key) : [...base, key], anchor: key };
}

/** The item rows on screen, top to bottom (folded folders and sections are not rendered). */
export const visibleItems = (from: Element): string[] =>
  [...(from.closest('nav')?.querySelectorAll<HTMLElement>('[data-item]') ?? [])].map((row) => row.dataset.item!);
