import { describe, expect, it } from 'vitest';
import { translateServerMessage as t } from './serverMessages';

describe('server messages', () => {
  it('gives each person their own language, whichever the server wrote', () => {
    expect(t('This account cannot access that workspace.', 'pt-BR')).toMatch(/^Esta conta não tem acesso/);
    expect(t('Este link é somente leitura.', 'en')).toBe('This link is read-only.');
    expect(t('O Joinlet está ocupado; o envio será repetido em 5 s. / Joinlet is busy; sending again in 5 s.', 'en')).toBe('Joinlet is busy; sending again in 5 s.');
  });
  it('keeps the variable parts', () => {
    expect(t('A branch "x/y" já existe; escolha outro nome.', 'en')).toBe('Branch "x/y" already exists; choose another name.');
    expect(t('Não foi possível abrir a pasta do repositório (EACCES).', 'en')).toMatch(/^No permission/);
    expect(t('gh pr view falhou: no auth', 'pt-BR')).toBe('Não foi possível consultar o PR. Confira `gh auth status` e a conexão. Detalhe: no auth');
  });
  it('leaves what it does not know alone', () => {
    expect(t('meu diagrama', 'en')).toBeUndefined();
  });
});
