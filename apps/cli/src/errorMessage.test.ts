import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorMessage } from './errorMessage';

const system = (code: string, path: string) => Object.assign(new Error(`${code}: lstat '${path}'`), { code, path });

describe('errorMessage', () => {
  afterEach(() => vi.unstubAllEnvs());
  const lang = (value: string) => { vi.stubEnv('LC_ALL', ''); vi.stubEnv('LC_MESSAGES', ''); vi.stubEnv('LANG', value); };

  it('says what happened and what to do, in the terminal language', () => {
    lang('pt_BR.UTF-8');
    expect(errorMessage(system('ENOENT', '/x'))).toBe('O caminho "/x" não existe. Confira o caminho e rode o comando de novo.');
    lang('en_US.UTF-8');
    expect(errorMessage(system('EACCES', '/x'))).toBe('No permission to access "/x". Allow access and run the command again.');
  });

  it('keeps raw text in the technical detail only, and leaves our own messages alone', () => {
    lang('en_US.UTF-8');
    expect(errorMessage(new TypeError('x is undefined'))).toMatch(/^Something went wrong\..*\nTechnical detail: x is undefined$/);
    expect(errorMessage(new Error('fatal: not a git repository'))).toMatch(/^Git refused/);
    expect(errorMessage(new Error('Frase nossa.'))).toBe('Error: Frase nossa.');
  });
});
