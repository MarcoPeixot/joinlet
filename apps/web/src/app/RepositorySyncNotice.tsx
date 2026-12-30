import { useEffect, useRef, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import type { RepositoryStatus } from '@strukt/workspace/repository-contracts';
import { registerTranslations, uiText } from '../i18n';
import { requestAuthHeaders } from '../workspace/requestAuth';
import { retrySave } from '../workspace/boot';
import { closeCopy, keptCopies, useKeptVersion, useWorkspace, workspace } from '../workspace/appWorkspace';
import { useStore } from 'zustand';
import { KeptVersion, keptButton } from './KeptVersion';

registerTranslations({
  'O Joinlet neste computador parou. Rode "joinlet open" de novo na pasta; esta aba volta a salvar sozinha. Se o terminal disser que a porta está ocupada, feche o que a ocupa e rode de novo.': 'Joinlet on this computer stopped. Run "joinlet open" in the folder again; this tab will resume saving by itself. If the terminal says the port is taken, close what holds it and run it again.',
  'A porta {0}, usada por esta pasta, está ocupada, então o Joinlet abriu em outro endereço. A aba antiga e o agente usam a porta {0}: feche o que a ocupa e rode "joinlet open" de novo.': 'Port {0}, used by this folder, is taken, so Joinlet opened on another address. The old tab and the agent use port {0}: close what holds it and run "joinlet open" again.',
  'Computador desconectado: a pasta parou de sincronizar. Rode "joinlet connect" de novo nela.': 'Computer disconnected: the folder stopped synchronizing. Run "joinlet connect" in it again.',
  'A pasta do projeto foi movida ou apagada e a sincronização parou. Devolva a pasta ao lugar, ou abra o Joinlet na pasta nova.': 'The project folder was moved or deleted and synchronization stopped. Put it back, or open Joinlet in the new folder.',
  'Pasta sem código para ler: ela está vazia ou é ignorada pelo Git. Abra a pasta que tem o código, ou tire-a do .gitignore.': 'There is no code to read in this folder: it is empty or ignored by Git. Open the folder that has the code, or remove it from .gitignore.',
  'A pasta e o Joinlet mudaram o mesmo ponto de {0}. As duas versões estão guardadas; veja-as e escolha qual vale.': 'The folder and Joinlet changed the same place in {0}. Both versions are kept; look at them and choose which one wins.',
  'Ver as duas versões e escolher': 'See both versions and choose',
  'O que não se chocou é mantido.': 'Everything that did not clash is kept.',
  'Estas duas versões não dá para juntar: a escolhida vale inteira, e a outra fica guardada.': 'These two versions cannot be joined: the one you choose is used entirely, and the other is kept aside.',
  'Uma das versões mudou enquanto você olhava. Confira a nova antes de escolher.': 'One of the versions changed while you were looking. Check the new one before choosing.',
  'A outra versão de {0} está guardada.': 'The other version of {0} is kept.',
  'Voltar para a outra versão': 'Go back to the other version',
  'Fechar': 'Close',
  'O arquivo mudou ou foi apagado no disco enquanto era editado. A versão que não ficou está guardada em .arch/{0}.': 'The file changed or was deleted on disk while being edited. The version that was not kept is in .arch/{0}.',
  'O conflito em {0} já foi resolvido em outra tela. Ficou assim:': 'The conflict in {0} was already resolved on another screen. This is how it ended up:',
  'O arquivo mudou depois da escolha, então ela não foi desfeita.': 'The file changed after the choice, so it was not undone.',
  'Mudanças feitas no Joinlet ainda não chegaram à pasta. Veja o terminal do "joinlet connect": ele diz o que impede. Se ele estiver parado, rode o comando de novo.': 'Changes made in Joinlet have not reached the folder yet. Check the "joinlet connect" terminal: it says what is in the way. If it stopped, run the command again.',
  'A análise da pasta falhou e a sincronização está parada. Veja o terminal; o botão Sincronizar, no painel Repositório, tenta de novo.': 'The folder analysis failed and synchronization is stopped. Check the terminal; Synchronize, in the Repository panel, tries again.',
  'No Joinlet': 'In Joinlet',
  'Na pasta': 'In the folder',
  'O GitHub e o Joinlet mudaram o mesmo ponto de {0}. As duas versões estão guardadas; veja-as e escolha qual vale.': 'GitHub and Joinlet changed the same place in {0}. Both versions are kept; look at them and choose which one wins.',
  'No GitHub': 'On GitHub',
  'Manter a do GitHub': "Keep GitHub's",
  '(apagado)': '(deleted)',
  'Manter a do Joinlet': "Keep Joinlet's",
  'Manter a da pasta': "Keep the folder's",
  'Não foi possível resolver o conflito. Tente de novo.': 'The conflict could not be resolved. Try again.',
});

type Connection = RepositoryStatus & { kind?: 'local' | 'github'; conflicts?: string[]; discarded?: string[]; stuck?: boolean };
type Versions = { path: string; cloud: string | null; folder: string | null; version: string; whole: boolean };
type Resolved = { id: string; path: string; text: string | null };
const INTERVAL = 5000;

async function call(path: string, body?: unknown) {
  const response = await fetch(path, body === undefined ? { headers: requestAuthHeaders(), signal: AbortSignal.timeout(20_000) } : { method: 'POST', headers: { 'content-type': 'application/json', ...requestAuthHeaders() }, body: JSON.stringify(body) });
  if (!response.ok) throw Object.assign(Error(), { status: response.status, body: await response.json().catch(() => null) as unknown });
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
  const [closed, setClosed] = useState<string[]>([]);
  const [resolved, setResolved] = useState<Resolved[]>([]);
  const source = useWorkspace((s) => s.source);
  const manifest = useWorkspace((s) => s.data?.manifest);
  const save = useWorkspace((s) => s.save);
  // A deleted item has no version to go back to.
  const listed = (path: string) => {
    const item = /^(diagrams|docs|sketches)\/(.+?)\.(?:strukt\.json|layout\.json|md|excalidraw)$/.exec(path);
    return !item || !!manifest?.[item[1] as 'diagrams' | 'docs' | 'sketches'].some((entry) => entry.slug === item[2]);
  };
  const copies = useStore(keptCopies, (s) => s.list).filter((c) => source && c.adapter === workspace.storage());
  // The screen's list may be behind the disk's: the way back is only offered for an item both still have.
  const [onDisk, setOnDisk] = useState<string[]>([]);
  const copyNames = copies.map((c) => c.copy).join('\n');
  useEffect(() => {
    let active = true;
    void Promise.all(copies.map(async (c) => (await c.listed().catch(() => false) ? c.copy : ''))).then((found) => { if (active) setOnDisk(found); });
    return () => { active = false; };
    // `save`: an undone deletion is in the manifest on screen before it is on disk.
  }, [copyNames, manifest, save]);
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
    else if (c.stuck && !c.conflicts?.length) messages.add(uiText('Mudanças feitas no Joinlet ainda não chegaram à pasta. Veja o terminal do "joinlet connect": ele diz o que impede. Se ele estiver parado, rode o comando de novo.'));
    else if (c.phase === 'error' && c.kind !== 'github') messages.add(uiText('A análise da pasta falhou e a sincronização está parada. Veja o terminal; o botão Sincronizar, no painel Repositório, tenta de novo.'));
  }
  const conflicted = connections.flatMap((c) => (c.conflicts ?? []).map((path) => ({ id: c.id, path, github: c.kind === 'github' })));
  const undoable = connections.flatMap((c) => (c.discarded ?? []).map((path) => ({ id: c.id, path }))).filter(({ id, path }) => !closed.includes(id + path));
  const update = (c: Connection) => { setFailed(false); setConnections((all) => all.map((x) => (x.id === c.id ? c : x))); };
  if (!messages.size && !conflicted.length && !undoable.length && !resolved.length && !copies.length) return null;
  return (
    <div role="status" aria-live="polite" className="sk-float absolute left-1/2 top-[60px] z-30 flex max-h-[60vh] w-[min(560px,92vw)] -translate-x-1/2 flex-col gap-2 overflow-y-auto rounded-lg px-3 py-2 text-caption">
      {[...messages].map((message) => <p key={message} className="flex items-start gap-2"><TriangleAlert size={14} className="mt-0.5 shrink-0 text-danger" />{message}</p>)}
      {conflicted.map(({ id, path, github }) => <Conflict key={id + path} id={id} path={path} github={github} onFail={() => setFailed(true)} onDone={update} onResolved={(text) => { setFailed(false); setResolved((all) => [...all.filter((r) => r.id + r.path !== id + path), { id, path, text }]); }} />)}
      {resolved.map((r) => (
        <div key={r.id + r.path} className="flex flex-col gap-1 border-t border-line pt-2">
          <p>{uiText('O conflito em {0} já foi resolvido em outra tela. Ficou assim:', [`.arch/${r.path}`])}</p>
          <pre className="max-h-32 overflow-auto rounded-control bg-panel-2 p-2 font-mono">{r.text ?? uiText('(apagado)')}</pre>
          <button type="button" className={`${keptButton} self-start`} onClick={() => setResolved((all) => all.filter((x) => x !== r))}>{uiText('Fechar')}</button>
        </div>
      ))}
      {undoable.map(({ id, path }) => <KeptVersion key={id + path} message={uiText('A outra versão de {0} está guardada.', [`.arch/${path}`])} undo={() => call(`/api/repositories/${encodeURIComponent(id)}/conflicts/undo`, { path }).then((c) => update(c as Connection))} onClose={() => setClosed((all) => [...all, id + path])} />)}
      {copies.map((c) => <KeptVersion key={c.copy} message={uiText('O arquivo mudou ou foi apagado no disco enquanto era editado. A versão que não ficou está guardada em .arch/{0}.', [c.copy])} undo={listed(c.path) && onDisk.includes(c.copy) ? () => useKeptVersion(c) : undefined} onClose={() => closeCopy(c.copy)} />)}
      {failed && <p role="alert" className="text-danger">{uiText('Não foi possível resolver o conflito. Tente de novo.')}</p>}
    </div>
  );
}

/** The choice is only offered next to the two versions it decides between. */
function Conflict({ id, path, github, onDone, onFail, onResolved }: { id: string; path: string; github: boolean; onDone(connection: Connection): void; onFail(): void; onResolved(text: string | null): void }) {
  const [versions, setVersions] = useState<Versions | null>(null);
  const [busy, setBusy] = useState(false);
  const [changed, setChanged] = useState(false);
  const url = `/api/repositories/${encodeURIComponent(id)}/conflicts`;
  // Someone else chose first: that is not a failure.
  const refused = (error: unknown) => {
    const { status, body } = error as { status?: number; body?: Versions & { text: string | null } };
    if (status === 410 && body) onResolved(body.text);
    else if (status === 409 && body?.version) { setVersions(body); setChanged(true); }
    else onFail();
  };
  const choose = async (choice: 'cloud' | 'folder') => {
    setBusy(true);
    try { onDone(await call(url, { path, choice, version: versions!.version }) as Connection); }
    catch (error) { refused(error); }
    finally { setBusy(false); }
  };
  return (
    <div className="flex flex-col gap-2 border-t border-line pt-2">
      <p>{uiText(github ? 'O GitHub e o Joinlet mudaram o mesmo ponto de {0}. As duas versões estão guardadas; veja-as e escolha qual vale.' : 'A pasta e o Joinlet mudaram o mesmo ponto de {0}. As duas versões estão guardadas; veja-as e escolha qual vale.', [`.arch/${path}`])}</p>
      <details onToggle={(event) => { if (event.currentTarget.open) void call(`${url}?path=${encodeURIComponent(path)}`).then((v) => setVersions(v as Versions)).catch(refused); }}>
        <summary className="cursor-pointer">{uiText('Ver as duas versões e escolher')}</summary>
        {versions && <>
          {([['No Joinlet', versions.cloud], [github ? 'No GitHub' : 'Na pasta', versions.folder]] as const).map(([title, text]) => (
            <div key={title}><p className="mt-1 font-medium">{uiText(title)}</p><pre className="max-h-32 overflow-auto rounded-control bg-panel-2 p-2 font-mono">{text ?? uiText('(apagado)')}</pre></div>
          ))}
          <p className="mt-2 text-muted">{versions.whole ? uiText('Estas duas versões não dá para juntar: a escolhida vale inteira, e a outra fica guardada.') : uiText('O que não se chocou é mantido.')}</p>
          {changed && <p role="alert" className="mt-1 text-danger">{uiText('Uma das versões mudou enquanto você olhava. Confira a nova antes de escolher.')}</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className={keptButton} disabled={busy} onClick={() => void choose('cloud')}>{uiText('Manter a do Joinlet')}</button>
            <button type="button" className={keptButton} disabled={busy} onClick={() => void choose('folder')}>{uiText(github ? 'Manter a do GitHub' : 'Manter a da pasta')}</button>
          </div>
        </>}
      </details>
    </div>
  );
}
