import { createStore } from 'zustand/vanilla';
import { uiText } from '../i18n';
/**
 * The shared session stopped letting this tab in: signed out or expired, invite revoked, or no access to the workspace.
 * Whoever notices (a socket, a request) calls `accessEnded`; boot locks the workspace and `LiveNotices` says why, once.
 */
export const ACCESS_ENDED = uiText("Seu acesso a este compartilhamento terminou: o convite foi revogado ou expirou. Peça um novo link a quem compartilhou.");
export const SIGNED_OUT = uiText("Sua sessão terminou. Entre de novo para continuar.");
export const NO_ACCESS = uiText("A conta em uso neste navegador não tem acesso a este workspace.");

export type AccessEnd = 'signed-out' | 'revoked';
export const accessStore = createStore<{ ended: { kind: AccessEnd; message: string } | null }>()(() => ({ ended: null }));

let handler: ((message: string) => void) | null = null;

/** A new session (or a test) starts clean. */
export function setAccessEndedHandler(next: ((message: string) => void) | null): void {
  handler = next;
  accessStore.setState({ ended: null });
}

export const hasAccessEnded = (): boolean => accessStore.getState().ended !== null;

export function accessEnded(message: string = ACCESS_ENDED, kind: AccessEnd = 'revoked'): void {
  if (hasAccessEnded()) return;
  accessStore.setState({ ended: { kind, message } });
  handler?.(message);
}

let checking: Promise<void> | null = null;

/**
 * A refused request or socket says little: asks the session itself whether this tab is still let in. A network failure
 * or a server error says nothing, so nothing changes.
 */
export function checkSession(session: { apiBase?: string; repo: string; mode?: 'lan' | 'cloud' }): Promise<void> {
  checking ??= (async () => {
    try {
      const query = session.mode === 'cloud' ? `?workspace=${encodeURIComponent(session.repo)}` : '';
      const response = await fetch(`${session.apiBase ?? '/api'}/remote/session${query}`);
      if (response.status !== 401 && response.status !== 403) return;
      const body = await response.json().catch(() => ({})) as { code?: string };
      // A 403 with a code is a plan limit, not a lost membership.
      if (response.status === 403) return body.code ? undefined : accessEnded(NO_ACCESS);
      if (body.code === 'invite_ended') accessEnded();
      else accessEnded(SIGNED_OUT, 'signed-out');
    } catch { /* offline: the reconnection goes on */ }
  })().finally(() => { checking = null; });
  return checking;
}
