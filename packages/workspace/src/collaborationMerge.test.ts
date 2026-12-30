import { describe, expect, it } from 'vitest';
import { mergeTexts } from './collaborationMerge';

describe('mergeTexts', () => {
  it('takes changes made in different places, each once', () => {
    expect(mergeTexts('a\nmeio\nfim\n', 'a\nmeio\nfim\ndigitado', 'fora\na\nmeio\nfim\n')).toBe('fora\na\nmeio\nfim\ndigitado');
    expect(mergeTexts('um dois tres quatro', 'UM dois tres quatro', 'um dois tres QUATRO')).toBe('UM dois tres QUATRO');
  });
  it('does not repeat what one side already has', () => {
    expect(mergeTexts('inicio\n', 'inicio\nAAA BBB ', 'inicio\nAAA ')).toBe('inicio\nAAA BBB ');
    expect(mergeTexts('inicio\n', 'inicio\nEXT;BBB;', 'inicio\nEXT;')).toBe('inicio\nEXT;BBB;');
  });
  it('keeps both sides of the same place, what they share once', () => {
    const merged = mergeTexts('', 't1;t2;', 't1;x3;');
    for (const piece of ['t1;', 't2;', 'x3;', 'Aviso do Joinlet']) expect(merged.split(piece)).toHaveLength(2);
  });
  it('handles a large text with small changes', () => {
    const base = 'linha de texto\n'.repeat(20_000);
    expect(mergeTexts(base, `${base}fim`, `começo\n${base}`)).toBe(`começo\n${base}fim`);
  });
});
