import { describe, expect, it } from 'vitest';
import { mergeTexts } from './collaborationMerge';

describe('mergeTexts', () => {
  it('takes changes made in different places, each once', () => {
    expect(mergeTexts('a\nmeio\nfim\n', 'a\nmeio\nfim\ndigitado', 'fora\na\nmeio\nfim\n')).toBe('fora\na\nmeio\nfim\ndigitado');
    expect(mergeTexts('um dois tres quatro', 'UM dois tres quatro', 'um dois tres QUATRO')).toBe('UM dois tres QUATRO');
  });
  it('does not repeat what one side already has', () => {
    expect(mergeTexts('inicio\n', 'inicio\nAAA BBB ', 'inicio\nAAA ', 'behind')).toBe('inicio\nAAA BBB ');
    expect(mergeTexts('inicio\n', 'inicio\nEXT;BBB;', 'inicio\nEXT;', 'behind')).toBe('inicio\nEXT;BBB;');
  });
  const warned = (text: string) => text.includes('Aviso do Joinlet');
  it('keeps both of what was added at the same point, whole and without a warning', () => {
    for (const how of ['live', 'reopened'] as const) {
      expect(mergeTexts('# Lista\n', '# Lista\n- item da ana\n', '# Lista\n- item do agente\n', how)).toBe('# Lista\n- item da ana\n- item do agente\n');
    }
    expect(mergeTexts('', 't1;t2;', 't1;x3;', 'behind')).toBe('t1;t2;\nx3;');
  });
  it('keeps both lines whole where both rewrote the same words, with nothing else in a live room', () => {
    expect(mergeTexts('um dois tres', 'um aqui tres', 'um fora tres')).toBe('um aqui tres\num fora tres');
  });
  it.each([
    ['a list item', '- a\n- b\n', '- a\n- b\n- leite\n', '- a\n- b\n- ovos\n', '- a\n- b\n- leite\n- ovos\n'],
    ['a sentence', 'O cliente paga.\n', 'O cliente nao paga.\n', 'O cliente sempre paga e nao reclama.\n', 'O cliente nao sempre paga e nao reclama.\n'],
    ['a table cell', '| a | 1 |\n', '| a | 10 |\n', '| a | 11 |\n', '| a | 10 |\n| a | 11 |\n'],
    ['a code block', '```\nx();\n```\n', '```\ny();\n```\n', '```\nz();\n```\n', '```\ny();\nz();\n```\n'],
    ['a short change the person’s line contains', 'status: aberto\n', 'status: nao sei se pago\n', 'status: pago\n', 'status: nao sei se pago\nstatus: pago\n'],
    ['both only adding', 'fim', 'fim!', 'fim?', 'fim!?'],
    ['the same change', 'fim\n', 'o fim\n', 'o fim\n', 'o fim\n'],
  ])('does not break %s', (_name, base, ours, theirs, expected) => {
    expect(mergeTexts(base, ours, theirs)).toBe(expected);
  });

  const numbered = (count: number, line: (i: number) => string) => Array.from({ length: count }, (_, i) => `${line(i)}\n`).join('');
  const old = (i: number) => `linha ${i} texto antigo fim.`;
  it.each([
    ['a word changed in 1,600 lines', 1_600, (i: number) => `linha ${i} texto novo fim.`],
    ['every line reindented', 4_000, (i: number) => `    ${old(i)}`],
    ['many changes in 1.1 MB', 34_000, (i: number) => `linha ${i} texto novo fim.`],
  ])('does not double the text: %s', (_name, count, line) => {
    const base = numbered(count, old), typed = base.replace('fim.', 'fim. oi');
    expect(mergeTexts(base, typed, numbered(count, line))).toBe(numbered(count, line).replace('fim.', 'fim. oi'));
    // Lines added outside as well: they can no longer be paired, and still only what was typed is added.
    const outside = `${numbered(count, line)}mais uma\n`;
    expect(mergeTexts(base, typed, outside).length).toBeLessThanOrEqual(outside.length + 40);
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
