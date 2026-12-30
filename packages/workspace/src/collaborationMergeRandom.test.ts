import { describe, expect, it } from 'vitest';
import { mergeTexts } from './collaborationMerge';

/** Short words that repeat, as in any sentence. What a side writes is unique, so it can be told apart. */
const VOCABULARY = ['a', 'o', 'de', 'não', 'é', 'fila', 'usa', 'com', 'TTL', 'curto'];

const words = (text: string) => text.split(/[\s.]+/).filter(Boolean);
const count = (list: string[]) => list.reduce((map, word) => map.set(word, (map.get(word) ?? 0) + 1), new Map<string, number>());

/** A sentence and two edits of it that meet at one place: each inserts, removes or replaces there and maybe elsewhere. */
function sample(seed: number) {
  let state = seed;
  const random = (n: number) => { state = (state * 48_271) % 2_147_483_647; return state % n; };
  const base = Array.from({ length: 4 + random(8) }, () => VOCABULARY[random(VOCABULARY.length)]!);
  const meet = random(base.length);
  const side = (name: string) => {
    const before = base.map(() => [] as string[]), removed = base.map(() => false);
    let written = 0;
    for (let edit = 0, edits = 1 + random(3); edit < edits; edit++) {
      const at = edit ? random(base.length) : meet, kind = random(3);
      if (kind !== 1) before[at]!.push(`${name}${written++}`);
      if (kind !== 0) for (let i = at, last = Math.min(base.length, at + 1 + random(2)); i < last; i++) removed[i] = true;
    }
    return `${base.flatMap((word, i) => [...before[i]!, ...removed[i] ? [] : [word]]).join(' ')}.`;
  };
  return { base: `${base.join(' ')}.`, ours: side('x'), theirs: side('y') };
}

/** What is wrong with `merged`, going only by the words each side added to and took from the base. */
function wrong(base: string, ours: string, theirs: string, merged: string): string | null {
  const [from, a, b, out] = [base, ours, theirs, merged].map((text) => count(words(text)));
  for (const word of new Set([...from!.keys(), ...a!.keys(), ...b!.keys(), ...out!.keys()])) {
    const had = from!.get(word) ?? 0, da = (a!.get(word) ?? 0) - had, db = (b!.get(word) ?? 0) - had, has = out!.get(word) ?? 0;
    // Least: each removed other copies. Most: both removed the same ones. Nothing written may go or come twice.
    const least = had + Math.min(da, 0) + Math.min(db, 0) + Math.max(da, db, 0), most = had + Math.min(Math.min(da, 0), Math.min(db, 0)) + Math.max(da, 0) + Math.max(db, 0);
    if (has < least || has > most) return `"${word}" ${has} times, expected ${least} to ${most}`;
  }
  let at = 0;
  const kept = words(base);
  for (const word of words(merged).filter((w) => VOCABULARY.includes(w))) {
    at = kept.indexOf(word, at) + 1;
    if (!at) return `"${word}" out of the order of the base`;
  }
  return null;
}

describe('mergeTexts, edits that meet in one place', () => {
  it.each([['live', false], ['behind', true]] as const)('%s: brings nothing removed back and loses nothing written, whichever side is which', (_name, behind) => {
    const failures: string[] = [];
    let conflicts = 0;
    const seeds = Number(process.env.SEEDS ?? 3_000);
    for (let seed = 1; seed <= seeds; seed++) {
      const { base, ours, theirs } = sample(seed * 7_919);
      const merged = mergeTexts(base, ours, theirs, behind), swapped = mergeTexts(base, theirs, ours, behind);
      // Both rewrote the same words: both lines stay whole, one below the other, which the other tests cover. A live room
      // shows that on a second line; behind, a line the other already holds is then left out on purpose.
      if ([mergeTexts(base, ours, theirs), mergeTexts(base, theirs, ours)].some((text) => text.includes('\n'))) { conflicts++; continue; }
      const problem = wrong(base, ours, theirs, merged) ?? wrong(base, theirs, ours, swapped)
        ?? (words(merged).sort().join() === words(swapped).sort().join() ? null : 'other words with the sides swapped');
      if (problem) failures.push(`seed ${seed}: ${problem}: ${JSON.stringify({ base, ours, theirs, merged, swapped })}`);
    }
    expect({ count: failures.length, first: failures.slice(0, 3) }).toEqual({ count: 0, first: [] });
    expect(conflicts).toBeLessThan(seeds * 0.7);
  });
});
