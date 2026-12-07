import { systemMessage, uiText } from '../i18n';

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
export function signOut(csrf: string): Promise<void> {
  return post('/api/remote/disconnect', csrf, {}, uiText('Não foi possível sair da conta.'));
}

/** Before leaving an open workspace: save pending edits and wait until collaborators acknowledged this tab's last ones. */
export async function prepareToLeave(): Promise<void> {
  const { workspace } = await import('./appWorkspace');
  await workspace.prepareSwitch();
  const { hasUnacknowledgedCollaborationEdits } = await import('./collaboration');
  if (hasUnacknowledgedCollaborationEdits()) throw new Error(uiText("Aguarde a sincronização das edições antes de trocar de workspace."));
}
