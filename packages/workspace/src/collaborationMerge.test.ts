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
  const warned = (text: string) => text.includes('Aviso do Joinlet');
  it('keeps both of what was added at the same point, whole and without a warning', () => {
    for (const how of ['live', 'reopened'] as const) {
      expect(mergeTexts('# Lista\n', '# Lista\n- item da ana\n', '# Lista\n- item do agente\n', how)).toBe('# Lista\n- item da ana\n- item do agente\n');
    }
    expect(mergeTexts('', 't1;t2;', 't1;x3;', 'behind')).toBe('t1;t2;x3;');
  });
  it('adds nothing to the text of a live room, even where both rewrote', () => {
    expect(mergeTexts('um dois tres', 'um aqui tres', 'um fora tres')).toBe('um aquifora tres');
  });
  it('warns a reopened room only where both rewrote the same stretch', () => {
    expect(warned(mergeTexts('um dois tres', 'um aqui tres', 'um fora tres', 'reopened'))).toBe(true);
    expect(warned(mergeTexts('um dois tres', 'um aqui tres', 'um dois tres fim', 'reopened'))).toBe(false);
  });
  it('handles a large text with small changes', () => {
    const base = 'linha de texto\n'.repeat(20_000);
    expect(mergeTexts(base, `${base}fim`, `começo\n${base}`)).toBe(`começo\n${base}fim`);
  });
});
