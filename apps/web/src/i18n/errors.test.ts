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

  it('says what to do for the two common Git refusals, and keeps our own Git message whole', () => {
    expect(parts(new Error("fatal: 'x' is already used by worktree at '/r'"))[0]).toMatch(/outro worktree/);
    expect(parts(new Error("fatal: Unable to create '/r/.git/index.lock': File exists."))[0]).toMatch(/index\.lock e tente de novo/);
    expect(parts(new Error('Git inventory failed or exceeded its output limit. Narrow the selected repository.'))).toEqual([expect.stringMatching(/pasta menor/)]);
  });

  it('never shows a credential from a remote address', () => {
    expect(errorText(new Error('fatal: unable to access https://ana:ghp_secret@github.com/a/b'))).not.toContain('ghp_secret');
  });

  it('passes our own messages through, with no detail', () => {
    expect(parts(new Error('Frase nossa.'))).toEqual(['Frase nossa.']);
    expect(parts('Outra frase.')).toEqual(['Outra frase.']);
  });
});
