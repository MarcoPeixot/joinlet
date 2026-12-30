import { uiText } from '../i18n';
import { errorText } from '../i18n/errors';

/** Where "Abrir pasta…" runs: the operator's browser preview, a hosted app (signed in or as a guest) or a local install. */
export interface FolderAccess {
  preview: boolean;
  guest: boolean;
  hosted: boolean;
}

/**
 * What to say when neither the connector nor the browser (no File System Access API) can open a folder.
 * `signIn` is true when signing in is the way forward, so the caller can offer it as the toast action.
 */
export function folderUnavailable(access: FolderAccess): { message: string; signIn: boolean } {
  if (access.preview) return { message: uiText('Este navegador não abre pastas. Use o Chrome ou o Edge para abrir uma pasta.'), signIn: false };
  if (access.guest) return { message: uiText('Para abrir uma pasta, entre na sua conta e conecte este computador, ou use o Chrome ou o Edge.'), signIn: true };
  if (access.hosted) return { message: uiText('Para abrir uma pasta, abra um workspace seu do Joinlet Cloud e conecte este computador, ou use o Chrome ou o Edge.'), signIn: false };
  return { message: uiText('Execute joinlet open no computador para escolher uma pasta.'), signIn: false };
}

const NETWORK = /Failed to fetch|NetworkError|Load failed|dynamically imported module|importScripts/i;
export const isOffline = (error: unknown): boolean =>
  globalThis.navigator?.onLine === false || NETWORK.test(error instanceof Error ? error.message : String(error));

export const folderPermissionMessage = (): string =>
  uiText('Sem permissão para a pasta. Clique no ícone ao lado do endereço, libere a edição de arquivos e tente de novo.');

/** A browser or network failure while working with a folder, as what happened and what to do. */
export function folderError(error: unknown): string {
  if (isOffline(error)) return uiText('Sem conexão com a internet. Confira a rede; nada foi perdido e o envio continua quando ela voltar.');
  const name = (error as { name?: string } | null)?.name ?? '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return folderPermissionMessage();
  if (['NotReadableError', 'NoModificationAllowedError', 'InvalidModificationError'].includes(name)) return uiText('O computador não deixa ler ou gravar nesta pasta. Confira as permissões dela no sistema e tente de novo.');
  if (name === 'NotFoundError') return uiText('A pasta não foi encontrada. Ela pode ter sido movida ou apagada: escolha a pasta de novo.');
  return errorText(error);
}
