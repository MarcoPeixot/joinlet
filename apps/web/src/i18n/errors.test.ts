import { describe, expect, it } from 'vitest';
import { DETAIL, errorText } from './errors';

const parts = (cause: unknown) => errorText(cause).split(DETAIL);

describe('errorText', () => {
  it('turns system errors into a sentence and keeps the raw text as detail', () => {
    for (const [cause, sentence] of [
      [new TypeError('Failed to fetch'), /Sem conexão com o Joinlet/],
      [new DOMException('An attempt was made to write to a file', 'NoModificationAllowedError'), /não deixa ler ou gravar/],
      [new DOMException('denied', 'NotAllowedError'), /Sem permissão/],
      [new Error("fatal: invalid reference: x"), /Git recusou/],
      [new Error('no git remotes found'), /Git recusou/],
      [new Error("EACCES: permission denied, lstat '/x'"), /Algo deu errado/],
      [new TypeError("Cannot read properties of undefined"), /Algo deu errado/],
    ] as const) {
      const [shown, detail] = parts(cause);
      expect(shown).toMatch(sentence);
      expect(detail).toContain((cause as Error).message);
    }
  });

  it('passes our own messages through, with no detail', () => {
    expect(parts(new Error('Frase nossa.'))).toEqual(['Frase nossa.']);
    expect(parts('Outra frase.')).toEqual(['Outra frase.']);
  });
});
