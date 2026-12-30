import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorMessage } from './errorMessage';

const system = (code: string, path: string) => Object.assign(new Error(`${code}: lstat '${path}'`), { code, path });

describe('errorMessage', () => {
  afterEach(() => vi.unstubAllEnvs());
  const lang = (value: string) => { vi.stubEnv('LC_ALL', ''); vi.stubEnv('LC_MESSAGES', ''); vi.stubEnv('LANG', value); };

  it('says what happened and what to do, in the terminal language', () => {
    lang('pt_BR.UTF-8');
    expect(errorMessage(system('ENOENT', '/x'))).toBe('O caminho "/x" não existe. Confira o caminho e rode o comando de novo.\nDetalhe técnico: ENOENT: lstat \'/x\'');
    lang('en_US.UTF-8');
    for (const code of ['EACCES', 'EPERM', 'ENOSPC', 'EROFS']) expect(errorMessage(system(code, '/x'))).toContain(`\nTechnical detail: ${code}: lstat`);
    expect(errorMessage(new Error('fatal: https://ana:ghp_secret@github.com/a/b'))).not.toContain('ghp_secret');
  });

  it('keeps raw text in the technical detail only, and leaves our own messages alone', () => {
    lang('en_US.UTF-8');
    expect(errorMessage(new TypeError('x is undefined'))).toMatch(/^Something went wrong\..*\nTechnical detail: x is undefined$/);
    expect(errorMessage(new Error('fatal: not a git repository'))).toMatch(/^Git refused/);
    expect(errorMessage(new Error('Frase nossa.'))).toBe('Error: Frase nossa.');
  });
});
