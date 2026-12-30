import { describe, expect, it } from 'vitest';
import { findPassage, searchDocs } from './find';

describe('passage search', () => {
  it('ignores case and accents and answers with positions in the original text', () => {
    const text = 'Antes. A Configuração  Única do banco.';
    const hit = findPassage(text, 'configuracao unica')!;
    expect(text.slice(hit.from, hit.to)).toBe('Configuração  Única');
    expect(findPassage(text.normalize('NFD'), 'CONFIGURAÇÃO')).not.toBeNull();
  });
  it('finds words of other scripts, where a mark is part of the letter', () => {
    for (const word of ['データ', '한국어', 'Йод', 'Ελληνικά']) expect(findPassage(`antes ${word} depois`, word), word).toEqual({ from: 6, to: 6 + word.length });
    expect(findPassage('Ελληνικά', 'ελληνικα')).not.toBeNull();
    expect(findPassage('テータ', 'データ')).toBeNull();
  });
  it('treats punctuation as text and needs two characters', () => {
    expect(findPassage('a (b) c', '(b)')).toEqual({ from: 2, to: 5 });
    expect(findPassage('abc', 'a')).toBeNull();
    expect(findPassage('abc', '.*')).toBeNull();
  });
  it('lists each matching document once, with the words around the match', () => {
    const bodies: Record<string, string> = { a: `${'x '.repeat(100)}a senha do cofre ${'y '.repeat(100)}`, b: 'nada' };
    const hits = searchDocs([{ slug: 'a', title: 'A' }, { slug: 'b', title: 'B' }], (slug) => bodies[slug], 'cofre');
    expect(hits).toHaveLength(1);
    expect(hits[0]!.snippet).toMatch(/^….*senha do cofre.*…$/);
    expect(hits[0]!.snippet.length).toBeLessThan(110);
  });
  it('stays fast over 150 documents and one of 300 KB', () => {
    const big = `${'palavra comum '.repeat(22_000)}agulha única`;
    const docs = Array.from({ length: 150 }, (_, i) => ({ slug: `d${i}`, title: `D${i}` }));
    const started = performance.now();
    const hits = searchDocs(docs, (slug) => (slug === 'd149' ? big : 'texto curto '.repeat(200)), 'agulha unica');
    expect(hits.map((hit) => hit.slug)).toEqual(['d149']);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
