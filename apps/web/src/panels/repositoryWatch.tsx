import './repositoryMessages';
import { useEffect, useState } from 'react';
import { TriangleAlert, X } from 'lucide-react';
import { uiText } from '../i18n';
import { aiStore } from '../ai/session';
import { hasPendingCodeEdits } from '../code/registry';
import { diagramStore } from '../state/appStore';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { uiStore, useUi } from '../ui/uiStore';
import { workspace } from '../workspace/appWorkspace';
import { catalogStore } from '../workspace/catalog';
import { requestAuthHeaders } from '../workspace/requestAuth';
import { problemMessage } from './repositoryMessages';

interface Watched { id: string; kind?: string; phase: string; updatedWorkspace?: string; problem?: string | null; error?: string }

/** How the person came back from GitHub's authorization page (`?github=` set by the server). */
let returned: string | null | undefined;
export function githubReturn(): string | null {
  if (returned !== undefined) return returned;
  const url = new URL(window.location.href);
  returned = url.searchParams.get('github');
  if (returned) {
    url.searchParams.delete('github');
    history.replaceState(null, '', url.href);
  }
  return returned;
}

const seen = new Map<string, string | undefined>();
let watching: string | null | undefined;
let reloading: Promise<unknown> | null = null;

/**
 * The server rewrites the workspace when it analyses the repository; read it again right away, and keep
 * reporting "writing" until it is in the sidebar.
 */
export async function syncCloudRepository<T extends Watched>(connections: T[]): Promise<T[]> {
  const project = catalogStore.getState().activeId;
  if (watching !== project) seen.clear();
  watching = project;
  // Also on the first look: the server may have written between the page's load and this answer.
  const stale = connections.filter((c) => c.updatedWorkspace && seen.get(c.id) !== c.updatedWorkspace);
  if (!stale.length) return connections;
  // Never over something not saved yet: the next poll tries again. `reload` itself refuses under a lock that matters.
  if (!workspace.hasUnsaved() && !hasPendingCodeEdits() && !diagramStore.getState().pending && aiStore.getState().status !== 'loading') {
    reloading ??= workspace.reload({ keepEdits: true }).finally(() => { reloading = null; });
    try {
      await reloading;
      for (const c of stale) seen.set(c.id, c.updatedWorkspace);
      return connections;
    } catch { /* offline, locked, or edited while reading */ }
  }
  return connections.map((c) => (stale.includes(c) ? { ...c, phase: 'sync' } : c));
}

export function PullRequestLink({ pull }: { pull: { url: string; state: string } }) {
  return <p className="text-caption">
    <span className="text-muted">{uiText(pull.state === 'merged' ? 'Pull request juntado' : pull.state === 'closed' ? 'Pull request fechado sem juntar' : 'Pull request aberto')} · </span>
    <a href={pull.url} target="_blank" rel="noreferrer" className="text-accent hover:underline">{uiText('Abrir pull request')} #{pull.url.split('/').at(-1)}</a>
  </p>;
}

const openPanel = () => uiStore.setState({ rightPanel: 'github' });

/** Keeps a cloud workspace in step with its repository and says, panel open or not, when publishing stops. */
export function RepositoryWatch() {
  const [stopped, setStopped] = useState<Watched | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const panelOpen = useUi((s) => s.rightPanel === 'github');
  useEffect(() => {
    if (githubReturn()) openPanel();
    let alive = true;
    const poll = async () => {
      try {
        const response = await fetch('/api/repositories', { headers: requestAuthHeaders(), signal: AbortSignal.timeout(20_000) });
        if (!response.ok) return;
        const connections = await syncCloudRepository<Watched>((await response.json()).connections);
        if (alive) setStopped(connections.find((c) => c.kind === 'github' && c.problem && c.problem !== 'no_code') ?? null);
      } catch { /* offline: the save indicator already says so */ }
    };
    void poll();
    const timer = setInterval(() => void poll(), 3000);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  const key = stopped ? `${stopped.id}:${stopped.problem}` : null;
  useEffect(() => { if (!key) setDismissed(null); }, [key]);
  if (!stopped || panelOpen || dismissed === key) return null;
  return <div role="alert" className="sk-float fixed left-1/2 top-16 z-50 flex w-[min(34rem,calc(100vw-2rem))] -translate-x-1/2 items-start gap-3 rounded-panel p-3 text-caption">
    <TriangleAlert size={16} className="mt-0.5 shrink-0 text-danger" />
    <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
      <p className="font-medium">{uiText('O Joinlet não está publicando no GitHub')}</p>
      <p>{problemMessage(stopped)} {uiText('Suas alterações continuam salvas na nuvem.')}</p>
      <Button size="sm" variant="secondary" onClick={openPanel}>{uiText('Abrir painel do GitHub')}</Button>
    </div>
    <IconButton label={uiText('Fechar aviso')} onClick={() => setDismissed(key)}><X size={14} /></IconButton>
  </div>;
}
