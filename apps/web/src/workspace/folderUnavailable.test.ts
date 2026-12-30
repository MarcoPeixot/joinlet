import { describe, expect, it } from 'vitest';
import english from '../i18n/en.json';
import { folderError, folderUnavailable } from './folderUnavailable';

const none = { preview: false, guest: false, hosted: false };

describe('folderUnavailable: the folder message matches where the app runs', () => {
  it('asks a hosted guest to sign in, never to run the connector alone', () => {
    const result = folderUnavailable({ ...none, hosted: true, guest: true });
    expect(result.signIn).toBe(true);
    expect(result.message).toContain('entre na sua conta');
    expect(result.message).not.toContain('joinlet connect');
  });

  it('points a signed-in hosted user outside Cloud to their own Cloud workspace', () => {
    const result = folderUnavailable({ ...none, hosted: true });
    expect(result.signIn).toBe(false);
    expect(result.message).toContain('Joinlet Cloud');
    expect(result.message).not.toContain('joinlet connect');
  });

  it('only suggests another browser in the preview, which has no accounts', () => {
    const result = folderUnavailable({ ...none, preview: true, guest: true });
    expect(result).toEqual({ message: 'Este navegador não abre pastas. Use o Chrome ou o Edge para abrir uma pasta.', signIn: false });
  });

  it('keeps the connector instructions for a local install', () => {
    expect(folderUnavailable(none)).toEqual({ message: 'Execute joinlet open no computador para escolher uma pasta.', signIn: false });
  });

  it('has an English translation for every message', () => {
    const catalog: Record<string, string> = english;
    for (const access of [none, { ...none, preview: true }, { ...none, guest: true }, { ...none, hosted: true }]) {
      expect(Object.hasOwn(catalog, folderUnavailable(access).message), folderUnavailable(access).message).toBe(true);
    }
  });
});

describe('folderError: what happened and what to do', () => {
  it.each([
    [new DOMException('x', 'NotAllowedError'), 'libere a edição'],
    [new DOMException('x', 'NotReadableError'), 'permissões dela no sistema'],
    [new DOMException('x', 'NotFoundError'), 'movida ou apagada'],
    [new TypeError('Failed to fetch'), 'Sem conexão'],
    [new Error('outro motivo'), 'outro motivo'],
  ])('%s', (error, says) => expect(folderError(error)).toContain(says));
});
