import { systemMessage, uiText } from '../i18n';
import { appUrl } from '../ui/urls';
import { hasAccessEnded } from './accessEnded';
import { writePlace } from './place';

/** The two ways out of a hosted session; both work without the workspace open (e.g. from the boot error screen). */
async function post(path: string, csrf: string, body: object, fallback: string): Promise<void> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-strukt-csrf': csrf },
    body: JSON.stringify(body),
  });
  if (response.ok) return;
  const data = await response.json().catch(() => null) as { error?: unknown } | null;
  throw new Error(typeof data?.error === 'string' ? systemMessage(data.error) : fallback);
}

/** Stops editing the GitHub repository `current` and opens the account's Joinlet Cloud workspaces again. */
export function returnToCloud(csrf: string, current: string): Promise<void> {
  return post('/api/github/select', csrf, { current, repo: null }, uiText('Não foi possível voltar ao Joinlet Cloud.'));
}

/** The account's Joinlet Cloud workspaces, as a GitHub-repository session sees them (empty when unavailable). */
export async function cloudWorkspaces(): Promise<{ id: string; name: string }[]> {
  const response = await fetch('/api/remote/workspaces').catch(() => null);
  const data = response?.ok ? await response.json().catch(() => null) as { workspaces?: unknown } | null : null;
  return Array.isArray(data?.workspaces) ? data.workspaces.filter((entry): entry is { id: string; name: string } => typeof entry?.id === 'string' && typeof entry?.name === 'string') : [];
}

/** Leaves the GitHub repository `current` straight into the Cloud workspace `id`. */
export async function openCloudWorkspace(csrf: string, current: string, id: string): Promise<void> {
  await prepareToLeave();
  await returnToCloud(csrf, current);
  const url = new URL(location.href);
  url.searchParams.set('workspace', id);
  url.searchParams.delete('connection');
  location.assign(url.href);
}

/** Ends this browser's session; the next load shows the sign-in screen. */
export async function signOut(csrf: string): Promise<void> {
  await post('/api/remote/disconnect', csrf, {}, uiText('Não foi possível sair da conta.'));
  writePlace('session', null);
}

/**
 * Before leaving an open workspace: save pending edits. What collaborators have not acknowledged stays in this browser,
 * so leaving then only needs the person's yes. Without access there is nothing left to save it with.
 */
export async function prepareToLeave(): Promise<void> {
  const { workspace } = await import('./appWorkspace');
  if (!hasAccessEnded()) await workspace.prepareSwitch();
  const { hasUnacknowledgedCollaborationEdits } = await import('./collaboration');
  if (hasUnacknowledgedCollaborationEdits() && !window.confirm(uiText("Há texto ainda não enviado. Ele continua guardado neste navegador. Sair mesmo assim?"))) {
    throw new Error(uiText("Nada mudou: o texto ainda não foi enviado."));
  }
}

/** The sign-in screen, coming back to `workspace` afterwards. */
export function signInAgain(workspace: string | null): void {
  const url = new URL(location.href);
  url.searchParams.set('account', 'login');
  if (workspace) url.searchParams.set('workspace', workspace);
  location.assign(url.href);
}

/** A link this account cannot open: signs out and asks for another one, on the same link. */
export async function switchAccount(): Promise<void> {
  await dropEndedInvite();
  const session = await fetch('/api/remote/session').then((response) => response.json()) as { csrf?: string };
  if (session.csrf) await signOut(session.csrf);
  signInAgain(null);
}

/** The host keeps the cookie of an invite that ended until its holder moves on (it still says who they were). */
const dropEndedInvite = () => fetch('/api/remote/session?leave=1').catch(() => null);

/** Out of a share that ended, or of a link this account cannot open, back to this account's own workspace. */
/** The ended-invite screen was shown: the server forgets the invite of someone signed in. */
export const sawEndedInvite = () => void fetch('/api/remote/session?seen=1').catch(() => null);
export async function leaveShare(): Promise<void> {
  await dropEndedInvite();
  location.assign(appUrl());
}
