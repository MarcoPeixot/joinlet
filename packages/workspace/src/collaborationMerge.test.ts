import { describe, expect, it } from 'vitest';
import { mergeTexts } from './collaborationMerge';

describe('mergeTexts', () => {
  it('takes changes made in different places, each once', () => {
    expect(mergeTexts('a\nmeio\nfim\n', 'a\nmeio\nfim\ndigitado', 'fora\na\nmeio\nfim\n')).toBe('fora\na\nmeio\nfim\ndigitado');
    expect(mergeTexts('um dois tres quatro', 'UM dois tres quatro', 'um dois tres QUATRO')).toBe('UM dois tres QUATRO');
  });
  it('does not repeat what one side already has', () => {
    expect(mergeTexts('inicio\n', 'inicio\nAAA BBB ', 'inicio\nAAA ', true)).toBe('inicio\nAAA BBB ');
    expect(mergeTexts('inicio\n', 'inicio\nEXT;BBB;', 'inicio\nEXT;', true)).toBe('inicio\nEXT;BBB;');
  });
  it('keeps both of what was added at the same point, whole and without a warning', () => {
    for (const behind of [false, true]) {
      expect(mergeTexts('# Lista\n', '# Lista\n- item da ana\n', '# Lista\n- item do agente\n', behind)).toBe('# Lista\n- item da ana\n- item do agente\n');
    }
    expect(mergeTexts('', 't1;t2;', 't1;x3;', true)).toBe('t1;t2;\nx3;');
  });
  it('keeps both lines whole where both rewrote the same words, with nothing else in a live room', () => {
    expect(mergeTexts('um dois tres', 'um aqui tres', 'um fora tres')).toBe('um aqui tres\num fora tres');
  });
  it.each([
    ['a list item', '- a\n- b\n', '- a\n- b\n- leite\n', '- a\n- b\n- ovos\n', '- a\n- b\n- leite\n- ovos\n'],
    ['a sentence', 'O cliente paga.\n', 'O cliente nao paga.\n', 'O cliente sempre paga e nao reclama.\n', 'O cliente sempre nao paga e nao reclama.\n'],
    ['a table cell', '| a | 1 |\n', '| a | 10 |\n', '| a | 11 |\n', '| a | 10 |\n| a | 11 |\n'],
    ['a code block', '```\nx();\n```\n', '```\ny();\n```\n', '```\nz();\n```\n', '```\ny();\nz();\n```\n'],
    ['a short change the person’s line contains', 'status: aberto\n', 'status: nao sei se pago\n', 'status: pago\n', 'status: nao sei se pago\nstatus: pago\n'],
    ['both only adding', 'fim', 'fim!', 'fim?', 'fim?!'],
    ['the same change', 'fim\n', 'o fim\n', 'o fim\n', 'o fim\n'],
  ])('does not break %s', (_name, base, ours, theirs, expected) => {
    expect(mergeTexts(base, ours, theirs)).toBe(expected);
  });

  it('keeps what was typed when it is only part of a word of the other side, behind', () => {
    expect(mergeTexts('- a\n', '- a\n- b', '- a\n- banana\n', true)).toBe('- a\n- b\n- banana\n');
    expect(mergeTexts('um dois', 'um tres', 'um tresentos', true)).toBe('um tres\num tresentos');
  });
  const block = `# Plano\n${[1, 2, 3, 4, 5, 6].map((i) => `velho ${i}\n`).join('')}fim\n`, typed = block.replace('velho 3', 'velho 3 oi');
  it.each([['the file only removes', typed, '# Plano\nfim\n'], ['the person only removes', '# Plano\nfim\n', typed]])('does not bring a removed block back when %s', (_name, ours, theirs) => {
    expect(mergeTexts(block, ours, theirs)).toBe('# Plano\nvelho 3 oi\nfim\n');
  });
  it('does not bring the old block back when the file sums it up', () => {
    expect(mergeTexts(block, typed, '# Plano\nresumo\nfim\n')).toBe('# Plano\nvelho 3 oi\nresumo\nfim\n');
  });
  it.each([
    ['O deploy não é automático.', 'O deploy é automático.', 'O deploy ainda não é automático.', 'O deploy ainda é automático.'],
    ['A fila usa Redis com TTL curto.', 'Hoje A usa Redis com TTL curto.', 'Nota.\nA fila usa Redis com curto.', 'Nota.\nHoje A usa Redis com curto.'],
  ])('does not bring back what one side removed where the other inserts: %s', (base, one, other, expected) => {
    expect(mergeTexts(base, one, other)).toBe(expected);
    expect(mergeTexts(base, other, one)).toBe(expected);
  });
  it.each([false, true])('keeps a whole line the file inserted before the line typed into, behind: %s', (behind) => {
    expect(mergeTexts('l1.\nl2.\n', 'l1.\nhoje l2.\n', 'l1.\n## Título\nl2.\n', behind)).toBe('l1.\n## Título\nhoje l2.\n');
  });
  it.each([
    ['custo 10.50 reais', 'custo 20.50 reais', 'custo 10.99 reais'],
    ['dia 2026-12-30.', 'dia 2026-11-30.', 'dia 2026-12-31.'],
  ])('keeps both lines rather than making up a value: %s', (base, ours, theirs) => {
    expect(mergeTexts(base, ours, theirs)).toBe(`${ours}\n${theirs}`);
  });
  it('still joins a sentence with commas and periods', () => {
    expect(mergeTexts('Hoje, o gato dorme. Depois come.', 'Ontem, o gato dorme. Depois come.', 'Hoje, o gato dorme. Depois bebe.')).toBe('Ontem, o gato dorme. Depois bebe.');
  });
  it('does not split a line, an emoji or a flag', () => {
    expect(mergeTexts('a\nfim\n', 'a\nQP1 fim\n', 'a\nQA1 fim\n')).toBe('a\nQA1 QP1 fim\n');
    expect(mergeTexts('👨‍👩‍👦\n', '👨‍👩‍👧‍👦\n', '👨‍👨‍👦\n')).toBe('👨‍👩‍👧‍👦\n👨‍👨‍👦\n');
    expect(mergeTexts('👍🏻\n', '👍🏽\n', '👍🏿\n')).toBe('👍🏽\n👍🏿\n');
    expect(mergeTexts('e\n', 'e\u0301\n', 'e\u0300\n')).toBe('e\u0301\ne\u0300\n');
  });

  const numbered = (count: number, line: (i: number) => string) => Array.from({ length: count }, (_, i) => `${line(i)}\n`).join('');
  const old = (i: number) => `linha ${i} texto antigo fim.`;
  it('does not double the text when the large change is the person’s', () => {
    const base = numbered(1_600, old), pasted = `${numbered(1_600, (i) => `nova ${i}`)}QP\n`, outside = base.replace('fim.', 'fim. QAG');
    for (const behind of [false, true]) {
      const merged = mergeTexts(base, pasted, outside, behind);
      expect(merged.length).toBeLessThan(pasted.length + 80);
      expect(merged.split('QAG')).toHaveLength(2);
      expect(merged.split('QP')).toHaveLength(2);
    }
  });
  it('is quick on many long lines rewritten by both', () => {
    const text = (side: string) => Array.from({ length: 200 }, (_, i) => `${Array.from({ length: 1_000 }, (_, j) => `${side}${(i * 7 + j * 13) % 97}`).join(' ')}\n`).join('');
    const [base, ours, theirs] = ['a', 'b', 'c'].map(text);
    const started = performance.now();
    const merged = mergeTexts(base!, ours!, theirs!, true);
    expect(performance.now() - started).toBeLessThan(4_000);
    expect(merged.length).toBeLessThanOrEqual(ours!.length + theirs!.length + 200);
  });
  it.each([['different', (i: number) => `linha ${i}`], ['all the same', () => 'x']])('is quick on 16,000 rewritten lines that are %s', (_name, line) => {
    const base = numbered(16_000, line), typed = `${numbered(16_000, (i) => `${line(i)} novo`)}mais\n`;
    const started = performance.now();
    mergeTexts(base, typed, base.replace(line(0), 'agente'), true);
    // Quadratic took 40 s here. Loose, because a loaded machine runs the whole suite ten times slower.
    expect(performance.now() - started).toBeLessThan(5_000);
  });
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
  it('handles a large text with small changes', () => {
    const base = 'linha de texto\n'.repeat(20_000);
    expect(mergeTexts(base, `${base}fim`, `começo\n${base}`)).toBe(`começo\n${base}fim`);
  });
});
