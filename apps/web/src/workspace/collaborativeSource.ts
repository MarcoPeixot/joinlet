import type { RemoteSession } from './remote';

/** Cloud has a fixed display label; GitHub and LAN labels also contain the repository id. */
export function isCollaborativeSource(label: string | undefined): boolean {
  return label === 'Joinlet Cloud' || /^(GitHub:|Rede local:|Local network:)/.test(label ?? '');
}

export function matchesCollaborationSession(label: string | undefined, session: Pick<RemoteSession, 'mode' | 'repo'> | null): boolean {
  if (!session || !isCollaborativeSource(label)) return false;
  return session.mode === 'cloud' ? label === 'Joinlet Cloud' : !!label?.includes(session.repo);
}
