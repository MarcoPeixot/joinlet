import { uiText } from '../i18n';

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
  return { message: uiText('Execute joinlet connect no computador para escolher uma pasta.'), signIn: false };
}
