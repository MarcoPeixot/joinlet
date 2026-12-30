import { useEffect, useRef, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import type { RepositoryStatus } from '@strukt/workspace/repository-contracts';
import { registerTranslations, uiText } from '../i18n';
import { requestAuthHeaders } from '../workspace/requestAuth';
import { retrySave } from '../workspace/boot';
import { useWorkspace } from '../workspace/appWorkspace';

registerTranslations({
  'O Joinlet neste computador parou. Rode "joinlet open" de novo na pasta; esta aba volta a salvar sozinha. Se o terminal disser que a porta está ocupada, feche o que a ocupa e rode de novo.': 'Joinlet on this computer stopped. Run "joinlet open" in the folder again; this tab will resume saving by itself. If the terminal says the port is taken, close what holds it and run it again.',
  'A porta {0}, usada por esta pasta, está ocupada, então o Joinlet abriu em outro endereço. A aba antiga e o agente usam a porta {0}: feche o que a ocupa e rode "joinlet open" de novo.': 'Port {0}, used by this folder, is taken, so Joinlet opened on another address. The old tab and the agent use port {0}: close what holds it and run "joinlet open" again.',
  'Computador desconectado: a pasta parou de sincronizar. Rode "joinlet connect" de novo nela.': 'Computer disconnected: the folder stopped synchronizing. Run "joinlet connect" in it again.',
  'A pasta do projeto foi movida ou apagada e a sincronização parou. Devolva a pasta ao lugar, ou abra o Joinlet na pasta nova.': 'The project folder was moved or deleted and synchronization stopped. Put it back, or open Joinlet in the new folder.',
  'Pasta sem código para ler: ela está vazia ou é ignorada pelo Git. Abra a pasta que tem o código, ou tire-a do .gitignore.': 'There is no code to read in this folder: it is empty or ignored by Git. Open the folder that has the code, or remove it from .gitignore.',
  'A pasta e o Joinlet mudaram o mesmo ponto de {0}. As duas versões estão guardadas; escolha qual vale. O que não se chocou é mantido.': 'The folder and Joinlet changed the same place in {0}. Both versions are kept; choose which one wins. Everything that did not clash is kept.',
  'Ver as duas versões': 'See both versions',
  'No Joinlet': 'In Joinlet',
  'Na pasta': 'In the folder',
  '(apagado)': '(deleted)',
  'Manter a do Joinlet': "Keep Joinlet's",
  'Manter a da pasta': "Keep the folder's",
  'O GitHub e o Joinlet mudaram o mesmo ponto de {0}. As duas versões estão guardadas; escolha qual vale. O que não se chocou é mantido.': 'GitHub and Joinlet changed the same place in {0}. Both versions are kept; choose which one wins. Everything that did not clash is kept.',
  'No GitHub': 'On GitHub',
  'Manter a do GitHub': "Keep GitHub's",
  'Não foi possível resolver o conflito. Tente de novo.': 'The conflict could not be resolved. Try again.',
});

type Connection = RepositoryStatus & { kind?: 'local' | 'github'; conflicts?: string[] };
type Versions = { path: string; cloud: string | null; folder: string | null };
const INTERVAL = 5000;

async function call(path: string, body?: unknown) {
  const response = await fetch(path, body === undefined ? { headers: requestAuthHeaders() } : { method: 'POST', headers: { 'content-type': 'application/json', ...requestAuthHeaders() }, body: JSON.stringify(body) });
  if (!response.ok) throw Object.assign(Error(), { status: response.status });
  return response.json();
}

/** Synchronization that stopped, or waits for the person: shown with the repository panel closed too. */
export function RepositorySyncNotice() {
  const [connections, setConnections] = useState<Connection[]>([]);
  const [offline, setOffline] = useState(false);
  const [failed, setFailed] = useState(false);
  const local = useRef(false);
  const saveFailed = useWorkspace((s) => s.save === 'error' && s.source?.kind === 'folder');
  const retry = useRef(saveFailed);
  retry.current = saveFailed;
  const [busyPort] = useState(() => new URLSearchParams(location.search).get('busy-port'));

  useEffect(() => {
    let active = true, timer: ReturnType<typeof setTimeout>, lost = false;
    const poll = async () => {
      try {
        const data = await call('/api/repositories') as { connections: Connection[] };
        if (!active) return;
        local.current = data.connections.some((c) => !c.kind);
        setConnections(data.connections);
        setOffline(false);
        // The engine is back: what could not be saved while it was away is written now.
        if (retry.current && lost) await retrySave();
        else lost = false;
      } catch (error) {
        // Only a local engine that was there and stopped answering; a static or signed-out page has nothing to say.
        if (!(error as { status?: number }).status && error instanceof TypeError) { lost = true; if (active && local.current) setOffline(true); }
      }
      if (active) timer = setTimeout(() => void poll(), INTERVAL);
    };
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, []);

  const messages = new Set<string>();
  if (offline) messages.add(uiText('O Joinlet neste computador parou. Rode "joinlet open" de novo na pasta; esta aba volta a salvar sozinha. Se o terminal disser que a porta está ocupada, feche o que a ocupa e rode de novo.'));
  if (busyPort && /^\d+$/.test(busyPort)) messages.add(uiText('A porta {0}, usada por esta pasta, está ocupada, então o Joinlet abriu em outro endereço. A aba antiga e o agente usam a porta {0}: feche o que a ocupa e rode "joinlet open" de novo.', [busyPort]));
  for (const c of offline ? [] : connections) {
    if (c.kind === 'local' && c.phase === 'disconnected') messages.add(uiText('Computador desconectado: a pasta parou de sincronizar. Rode "joinlet connect" de novo nela.'));
    else if (c.problem === 'folder_missing') messages.add(uiText('A pasta do projeto foi movida ou apagada e a sincronização parou. Devolva a pasta ao lugar, ou abra o Joinlet na pasta nova.'));
    else if (c.problem === 'no_code') messages.add(uiText('Pasta sem código para ler: ela está vazia ou é ignorada pelo Git. Abra a pasta que tem o código, ou tire-a do .gitignore.'));
  }
  const conflicted = connections.flatMap((c) => (c.conflicts ?? []).map((path) => ({ id: c.id, path, github: c.kind === 'github' })));
  if (!messages.size && !conflicted.length) return null;
  return (
    <div role="status" aria-live="polite" className="sk-float absolute left-1/2 top-[60px] z-30 flex max-h-[60vh] w-[min(560px,92vw)] -translate-x-1/2 flex-col gap-2 overflow-y-auto rounded-lg px-3 py-2 text-caption">
      {[...messages].map((message) => <p key={message} className="flex items-start gap-2"><TriangleAlert size={14} className="mt-0.5 shrink-0 text-danger" />{message}</p>)}
      {conflicted.map(({ id, path, github }) => <Conflict key={id + path} id={id} path={path} github={github} onFail={() => setFailed(true)} onDone={(c) => { setFailed(false); setConnections((all) => all.map((x) => (x.id === id ? c : x))); }} />)}
      {failed && <p role="alert" className="text-danger">{uiText('Não foi possível resolver o conflito. Tente de novo.')}</p>}
    </div>
  );
}

function Conflict({ id, path, github, onDone, onFail }: { id: string; path: string; github: boolean; onDone(connection: Connection): void; onFail(): void }) {
  const [versions, setVersions] = useState<Versions | null>(null);
  const [busy, setBusy] = useState(false);
  const url = `/api/repositories/${encodeURIComponent(id)}/conflicts`;
  const choose = async (choice: 'cloud' | 'folder') => {
    setBusy(true);
    try { onDone(await call(url, { path, choice }) as Connection); }
    catch { onFail(); }
    finally { setBusy(false); }
  };
  const button = 'rounded-control border border-line px-2 py-1 font-medium hover:border-accent disabled:opacity-50';
  return (
    <div className="flex flex-col gap-2 border-t border-line pt-2">
      <p>{uiText(github ? 'O GitHub e o Joinlet mudaram o mesmo ponto de {0}. As duas versões estão guardadas; escolha qual vale. O que não se chocou é mantido.' : 'A pasta e o Joinlet mudaram o mesmo ponto de {0}. As duas versões estão guardadas; escolha qual vale. O que não se chocou é mantido.', [`.arch/${path}`])}</p>
      <details onToggle={(event) => { if (event.currentTarget.open) void call(`${url}?path=${encodeURIComponent(path)}`).then((v) => setVersions(v as Versions)).catch(onFail); }}>
        <summary className="cursor-pointer">{uiText('Ver as duas versões')}</summary>
        {versions && ([['No Joinlet', versions.cloud], [github ? 'No GitHub' : 'Na pasta', versions.folder]] as const).map(([title, text]) => (
          <div key={title}><p className="mt-1 font-medium">{uiText(title)}</p><pre className="max-h-32 overflow-auto rounded-control bg-panel-2 p-2 font-mono">{text ?? uiText('(apagado)')}</pre></div>
        ))}
      </details>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={busy} onClick={() => void choose('cloud')}>{uiText('Manter a do Joinlet')}</button>
        <button type="button" className={button} disabled={busy} onClick={() => void choose('folder')}>{uiText(github ? 'Manter a do GitHub' : 'Manter a da pasta')}</button>
      </div>
    </div>
  );
}
