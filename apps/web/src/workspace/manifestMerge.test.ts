import { printManifest } from '@strukt/workspace';
import type { Manifest } from '@strukt/workspace';
import { describe, expect, it } from 'vitest';
import { mergeBoardTexts, mergeManifests, mergeManifestTexts, mergeJsonTexts, mergeSketchTexts } from './manifestMerge';

const manifest = (diagrams: Manifest['diagrams'], extra: Partial<Manifest> = {}): Manifest =>
  ({ version: 1, name: 'Loja', diagrams, docs: [], sketches: [], ...extra });
const slugs = (list: Manifest['diagrams']) => list.map((item) => item.slug);

describe('mergeManifests (three-way, per item)', () => {
  const base = manifest([{ slug: 'mapa', title: 'Mapa' }, { slug: 'outro', title: 'Outro' }]);

  it('keeps what both guests added, whoever wrote first', () => {
    const ana = manifest([...base.diagrams, { slug: 'do-ana', title: 'Do Ana' }]);
    const cris = manifest([...base.diagrams, { slug: 'do-cris', title: 'Do Cris' }]);
    const merged = mergeManifests(base, cris, ana);
    expect(slugs(merged.diagrams)).toEqual(['mapa', 'outro', 'do-ana', 'do-cris']);
  });

  it('a removal by either side wins over an untouched item', () => {
    const theirs = manifest([base.diagrams[0]!]);
    const mine = manifest([base.diagrams[1]!]);
    expect(slugs(mergeManifests(base, base, theirs).diagrams)).toEqual(['mapa']);
    expect(slugs(mergeManifests(base, mine, base).diagrams)).toEqual(['outro']);
    expect(slugs(mergeManifests(base, mine, theirs).diagrams)).toEqual([]);
  });

  it('a rename or move is taken from whoever changed it, mine first when both did', () => {
    const theirs = manifest([{ slug: 'mapa', title: 'Mapa novo' }, base.diagrams[1]!]);
    const mine = manifest([base.diagrams[0]!, { slug: 'outro', title: 'Outro', folder: 'Arquivo' }]);
    const merged = mergeManifests(base, mine, theirs);
    expect(merged.diagrams).toEqual([{ slug: 'mapa', title: 'Mapa novo' }, { slug: 'outro', title: 'Outro', folder: 'Arquivo' }]);
    const both = mergeManifests(base, manifest([{ slug: 'mapa', title: 'Meu' }, base.diagrams[1]!]), theirs);
    expect(both.diagrams[0]!.title).toBe('Meu');
  });

  it('takes the other side order and appends what is only mine', () => {
    const theirs = manifest([base.diagrams[1]!, base.diagrams[0]!]);
    const mine = manifest([...base.diagrams, { slug: 'novo', title: 'Novo' }]);
    expect(slugs(mergeManifests(base, mine, theirs).diagrams)).toEqual(['outro', 'mapa', 'novo']);
  });

  it('merges docs, sketches, the workspace name and the empty folders independently', () => {
    const theirs = manifest(base.diagrams, { name: 'Loja nova', docs: [{ slug: 'notas', title: 'Notas' }], folders: { docs: ['A'] } });
    const mine = manifest(base.diagrams, { sketches: [{ slug: 'rascunho', title: 'Rascunho' }], folders: { docs: ['B'] } });
    const merged = mergeManifests(base, mine, theirs);
    expect(merged.name).toBe('Loja nova');
    expect(merged.docs.map((item) => item.slug)).toEqual(['notas']);
    expect(merged.sketches.map((item) => item.slug)).toEqual(['rascunho']);
    expect(merged.folders?.docs).toEqual(['A', 'B']);
  });

  it('without a base, everything on either side is kept', () => {
    const merged = mergeManifests(null, manifest([{ slug: 'a', title: 'A' }]), manifest([{ slug: 'b', title: 'B' }]));
    expect(slugs(merged.diagrams)).toEqual(['b', 'a']);
  });
});

describe('mergeManifestTexts', () => {
  it('prints the canonical text, and falls back to mine when the other side is not a manifest', () => {
    const base = manifest([{ slug: 'mapa', title: 'Mapa' }]);
    const mine = manifest([{ slug: 'mapa', title: 'Mapa' }, { slug: 'x', title: 'X' }]);
    expect(mergeManifestTexts(printManifest(base), printManifest(mine), printManifest(base))).toBe(printManifest(mine));
    expect(mergeManifestTexts(printManifest(base), printManifest(mine), 'não é json')).toBe(printManifest(mine));
  });
});

it('merges workspace identity independently and preserves explicit logo removal', () => {
  const base = manifest([], { description: 'Before', logo: 'data:image/png;base64,AAAA' });
  const mine = { ...base, description: 'After' };
  const theirs = { ...base, logo: 'data:image/webp;base64,AAAA' };
  expect(mergeManifests(base, mine, theirs)).toMatchObject({ description: 'After', logo: theirs.logo });
  delete mine.logo;
  expect(mergeManifests(base, mine, theirs).logo).toBeUndefined();
});

describe('mergeJsonTexts', () => {
  const text = (value: unknown) => JSON.stringify(value);
  const merge = (base: unknown, mine: unknown, theirs: unknown) => JSON.parse(mergeJsonTexts(text(base), text(mine), text(theirs))!);
  it('keeps what each side added, removed or changed, mine winning on the same field', () => {
    const base = { cards: [{ id: 'a', x: 1 }, { id: 'b', x: 1 }], note: 'n' };
    const mine = { cards: [{ id: 'a', x: 2 }], note: 'n' };
    const theirs = { cards: [{ id: 'a', x: 3, y: 4 }, { id: 'b', x: 1 }, { id: 'c', x: 1 }], note: 'theirs' };
    expect(merge(base, mine, theirs)).toEqual({ cards: [{ id: 'a', x: 2, y: 4 }, { id: 'c', x: 1 }], note: 'theirs' });
  });
  it('refuses to pick between two edits of one text or list, and between an edit and a removal', () => {
    for (const [base, mine, theirs] of [
      [{ cards: [{ id: 'a', text: 't' }] }, { cards: [{ id: 'a', text: 'mine' }] }, { cards: [{ id: 'a', text: 'theirs' }] }],
      [{ steps: ['1'] }, { steps: ['1', 'mine'] }, { steps: ['1', 'theirs'] }],
      [{ cards: [{ id: 'a', x: 1 }] }, { cards: [] }, { cards: [{ id: 'a', x: 2 }] }],
      [{ cards: [{ id: 'a', x: 1 }] }, { cards: [{ id: 'a', x: 2 }] }, { cards: [] }],
    ]) expect(mergeJsonTexts(text(base), text(mine), text(theirs))).toBeNull();
  });
  it('refuses to guess between two texts that are not JSON', () => {
    expect(mergeJsonTexts('a', 'b', 'c')).toBeNull();
    expect(mergeJsonTexts('a', 'a', 'c')).toBe('c');
  });
});

describe('mergeBoardTexts', () => {
  const merged = (base: object, mine: object, theirs: object) => JSON.parse(mergeBoardTexts(JSON.stringify(base), JSON.stringify(mine), JSON.stringify(theirs))!.text);
  const at = (x: number, extra: object = {}) => ({ cards: [{ id: 'a', x, ...extra }] });
  const none = { cards: [] };
  it('lets a removal win over a move, from either side', () => {
    expect(merged(at(1), none, at(2))).toEqual(none);
    expect(merged(at(1), at(2), none)).toEqual(none);
  });
  it('keeps what was rewritten over a removal, and takes mine when both changed one value', () => {
    expect(merged(at(1, { text: 't' }), none, at(1, { text: 'new' }))).toEqual(at(1, { text: 'new' }));
    expect(merged(at(1, { color: 'a' }), at(2, { color: 'b' }), at(3, { color: 'c' }))).toEqual(at(2, { color: 'b' }));
  });
});

describe('mergeSketchTexts', () => {
  const scene = (...elements: [string, number, number, boolean?][]) => JSON.stringify({ type: 'excalidraw', elements: elements.map(([id, version, x, isDeleted]) => ({ id, version, x, isDeleted: !!isDeleted })) });
  const merged = (base: string, mine: string, theirs: string) => (JSON.parse(mergeSketchTexts(base, mine, theirs)!) as { elements: { id: string; x: number }[] }).elements.map((e) => [e.id, e.x]);
  it('gives an element both changed to the higher version, mine on a tie', () => {
    expect(merged(scene(['a', 1, 0]), scene(['a', 2, 1], ['m', 1, 5]), scene(['a', 3, 2], ['t', 1, 6]))).toEqual([['a', 2], ['t', 6], ['m', 5]]);
    expect(merged(scene(['a', 1, 0]), scene(['a', 2, 1]), scene(['a', 2, 2]))).toEqual([['a', 1]]);
  });
  it('keeps what one side changed over the other deleting it, and lets an untouched one go', () => {
    expect(merged(scene(['a', 1, 0]), scene(), scene(['a', 2, 2]))).toEqual([['a', 2]]);
    expect(merged(scene(['a', 1, 0]), scene(['a', 2, 1]), scene(['a', 9, 0, true]))).toEqual([['a', 1]]);
    expect(merged(scene(['a', 1, 0], ['b', 1, 0]), scene(['b', 1, 0]), scene(['a', 1, 0], ['b', 2, 3]))).toEqual([['b', 3]]);
  });
  it('keeps the file of an image one side deleted and the other moved, and drops the ones no element uses', () => {
    const image = (version: number) => ({ id: 'i', version, fileId: 'f' });
    const withFiles = (elements: object[], ...ids: string[]) => JSON.stringify({ elements, files: Object.fromEntries(ids.map((id) => [id, { id }])) });
    const out = JSON.parse(mergeSketchTexts(withFiles([image(1)], 'f', 'old'), withFiles([]), withFiles([image(2)], 'f', 'old'))!) as { files: object };
    expect(out.files).toEqual({ f: { id: 'f' } });
  });
});
