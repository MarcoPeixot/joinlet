import { agentReturn } from '../auth/agentReturn';
import { afterFirstLook, arriving, askForPost } from '../app/postVisit';
import { readPlace, writePlace } from './place';
import { journey } from '../onboarding/journey';
import { unsentStore, hasSavedText } from './unsent';
import { linkedItem } from './openLink';
import { SELF_HOSTED_PLAN } from '@strukt/workspace';
import { trackAnalytics } from '../analytics/client';
import { identifyNavigation, navigationPersistence } from './navigation';
import { acceptAccessPlan, loadAccessPlan } from '../settings/accessPlan';
import { allowsOptionalLogin, isBrowserGuest, isBrowserPreview, isHostedApp, setBrowserGuest } from '../settings/publicAccess';
import { assertBetaGrowth } from '@strukt/workspace';
import { fromServer, getLocale, uiText, textIn } from '../i18n';
import {
  CONTEXT_DIR, DEFAULT_WORKSPACE_NAME, VERSIONS_DIR, parseCommentsPath, createMemoryAdapter, loadWorkspace, newWorkspace, readFiles, replaceFiles, slugify,
  workspaceFiles, writeFiles,
} from '@strukt/workspace';
import type { StorageAdapter, WorkspaceData } from '@strukt/workspace';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { downloadBlob } from '../export/png';
import { flushCodeEdits, hasPendingCodeEdits, hasUnappliedCodeEdits } from '../code/registry';
import { exampleSnapshot } from '../samples/example';
import { COLLAB_WAITING_LOCK } from '../state/locks';
import { diagramStore } from '../state/appStore';
import { clearSnapshot, loadSnapshot } from '../state/persist';
import { enforceViewOnly } from '../state/viewOnly';
import { requestFit, showToast } from '../ui/uiStore';
import { versionStore } from '../versions/session';
import { setAccessEndedHandler } from './accessEnded';
import { workspace } from './appWorkspace';
import { canPickFolder, createFolderAdapter, hasPermission, pickFolder, requestPermission, hasStash, dropStash } from './folder';
import type { DirHandleLike } from './folder';
import { createIdbAdapter, loadBackendChoice, saveBackendChoice } from './idb';
import { folderError, folderPermissionMessage, folderUnavailable, isOffline } from './folderUnavailable';
import { createRepositoryAdapter } from './repository';
import { openProjectSdk } from './sdkSession';
import { createManifestSync, setManifestSync } from './manifestSync';
import type { AnalyzeMessage, AnalyzeProgress, AnalyzeReply, AnalyzeRequest } from './analyzeFolder.worker';
// A static import on purpose: an `import()` here splits one more script off the initial load (budget: e2e:production).
import { writeBatch } from '@strukt/workspace/repository-transaction';
import { createRemoteAdapter, initializeRemote, remoteSession } from './remote';
import type { RemoteSession } from './remote';
import { catalogHooks, catalogStore, LEGACY_WORKSPACE, loadCatalog, rememberWorkspace, updateCatalog, workspaceCount } from './catalog';
import type { WorkspaceLocation } from './catalog';
import { DETAIL, errorText } from '../i18n/errors';

// A project that left the list takes its kept text along; text still waiting to be written stays.
catalogHooks.left = (id) => { if (!hasStash(id)) dropStash(id); };

export type BootPhase =
  /** `since`: see `Opening` in app/BootScreen.tsx. */
  | { kind: 'loading'; since?: number }
  | { kind: 'ready' }
  | { kind: 'needs-permission'; folder: string }
  | { kind: 'needs-remote-auth'; mcpUrl: string }
  /** Another invite is waiting behind unsent text; `next` accepts it. */
  | { kind: 'before-invite'; next: string }
  | { kind: 'failed'; message: string; remote?: boolean; exits?: BootExits; denied?: boolean };

/** How to leave a hosted session that failed to open: its CSRF, and the GitHub repository when it was one. */
export interface BootExits { csrf: string; repo?: string }

const bootStore = createStore<{ phase: BootPhase }>()(() => ({ phase: { kind: 'loading', since: 0 } }));

export function useBootPhase(): BootPhase {
  return useStore(bootStore, (s) => s.phase);
}

export function getBootPhase(): BootPhase {
  return bootStore.getState().phase;
}

let adapter: StorageAdapter | null = null;
let sharedSession: RemoteSession | null = null;
export const collaborationSession = () => sharedSession;
/** The project list is this person's own; someone else's shared workspace has none to show. */
export const ownsProjects = () => !sharedSession || (sharedSession.mode === 'cloud' && sharedSession.owner === true);
/** The session came from a read-only link: nothing here can be edited (the host would refuse it anyway). */
export const isViewOnly = () => sharedSession?.readOnly === true;
/** A read-only link that cannot comment either: for this person the document is only read (a commenter still selects text in the editor). */
export const isReaderOnly = () => sharedSession?.readOnly === true && sharedSession.role !== 'comment';
/** Folder of the open workspace (or the one waiting for "Reabrir pasta"). */
let folder: DirHandleLike | null = null;

const reason = (err: unknown) => errorText(err);

/** Versions and the generated context sit next to the workspace files: zips and folder copies carry them too. */
function extraFiles(from: StorageAdapter): Promise<Record<string, string>> {
  return readFiles(from, (path) => ['repository.json', 'repository-state.json', 'sources.json', 'sync.json'].includes(path) || path.startsWith(`${VERSIONS_DIR}/`) || path.startsWith(`${CONTEXT_DIR}/`) || parseCommentsPath(path) !== null);
}

/** Opens `next` and returns its load warnings; the caller shows them with `announce`. */
export async function openWith(next: StorageAdapter, init: () => WorkspaceData, nextFolder: DirHandleLike | null = null): Promise<string[]> {
  const warnings = await workspace.open(next, init, { requireSaved: true });
  if (adapter && adapter !== next && sharedSession) (await import('./collaboration')).closeCollaborationClients();
  if (adapter !== next) { setManifestSync(null); (await import('./repositoryEvents')).stopFollowingRepository(); }
  if (!next.label.startsWith('GitHub:') && !next.label.startsWith(uiText("Rede local:")) && next.label !== 'Joinlet Cloud') sharedSession = null;
  adapter = next;
  folder = nextFolder;
  bootStore.setState({ phase: { kind: 'ready' } });
  return warnings;
}

export async function rememberOpened(location: WorkspaceLocation, id?: string): Promise<void> {
  const name = workspace.store.getState().data?.manifest.name;
  if (!name) return;
  try {
    // What a post's link opens is a visit: the person's last project stays the one to come back to.
    await rememberWorkspace(location, name, id, arriving());
    const logo = workspace.store.getState().data?.manifest.logo;
    const activeId = catalogStore.getState().activeId;
    if (location.kind === 'folder' && activeId && workspace.storage()) { identifyNavigation(workspace.storage()!, `folder:${activeId}`); navigationPersistence.write(workspace.storage()!, workspace.store.getState()); }
    if (activeId) await updateCatalog(catalog => catalog ? { ...catalog, entries: catalog.entries.map(entry => entry.id === activeId ? { ...entry, logo } : entry) } : { version: 1, activeId: null, entries: [] });
  }
  catch { catalogStore.setState({ activeId: id ?? null, available: false, error: uiText("Não foi possível atualizar a lista de projetos. O workspace aberto foi preservado.") }); }
}

async function resetProjectContext(root = ''): Promise<void> {
  return (await import('./projects')).resetProjectContext(root);
}

async function changeProject<T>(change: () => Promise<T>): Promise<T> {
  return (await import('./projects')).changeProject(change);
}

async function leaveRepository(root: string | undefined): Promise<void> {
  return (await import('./projects')).leaveRepository(root);
}

export async function createBrowserWorkspace(name: string): Promise<void> {
  return (await import('./projects')).createBrowserWorkspace(name);
}

export async function openRegisteredWorkspace(id: string): Promise<void> {
  await (await import('./projects')).openRegisteredWorkspace(id);
  trackAnalytics('workspace_reopened');
}

/** One toast for everything said after opening a workspace, so a later message never hides a load warning. */
function announce(messages: string[], warnings: string[]): void {
  const text = [...messages, ...warnings.slice(0, 1)].join(' ');
  if (text) afterFirstLook(() => showToast(warnings.length > 1 ? uiText("{0} (+{1} avisos)", [text, warnings.length - 1]) : text));
}

/** First run: the M1–M3 scratch diagram (if any) becomes the first diagram; otherwise the example. */
export function firstWorkspace(): { data: WorkspaceData; migrated: boolean } {
  const scratch = loadSnapshot();
  return scratch
    ? { data: newWorkspace(uiText(DEFAULT_WORKSPACE_NAME), { title: uiText("Sem título"), snapshot: scratch }), migrated: true }
    : { data: newWorkspace(uiText(DEFAULT_WORKSPACE_NAME), { title: uiText("Exemplo"), snapshot: exampleSnapshot() }), migrated: false };
}

/** What a first visit writes by itself: anything that differs from it is the person's work. */
/** What a first visit writes by itself, in each language it may have been visited in. */
export const pristineExamples = () => (['pt-BR', 'en'] as const).map((locale) => {
  const t = textIn(locale);
  return workspaceFiles(newWorkspace(t(DEFAULT_WORKSPACE_NAME), { title: t("Exemplo"), snapshot: exampleSnapshot(t) }));
});

/** Why nothing is saved here: a browser that blocks a site refuses all its storage; after any other failure what is stored is still there. */
export function unsavedNotice(): string {
  let blocked = false;
  try { globalThis.localStorage.getItem(''); } catch { blocked = true; }
  return blocked
    ? uiText("O navegador está bloqueando o armazenamento deste site: o que você fizer aqui some ao fechar ou recarregar a aba. Para guardar, permita os dados do site (cookies) nas configurações do navegador e recarregue, ou exporte um .zip antes de sair.")
    : uiText("Não foi possível abrir o que está guardado neste navegador. Nada foi apagado: recarregue a página para tentar de novo. O que você fizer aqui antes disso some; para guardar, exporte um .zip.");
}

async function openBrowser(): Promise<void> {
  let migrated = false;
  const init = () => {
    const first = firstWorkspace();
    migrated = first.migrated;
    return first.data;
  };
  folder = null;
  const idb = createIdbAdapter();
  // Only "IndexedDB itself is unavailable" (private browsing, quota) falls back to memory: a real
  // load/parse failure (corrupt strukt.json) must surface as 'failed' with its real cause, not this.
  try {
    await idb.list();
  } catch (error) {
    const warnings = await openWith(createMemoryAdapter({}, uiText("Memória (não salva)")), init);
    // With its technical detail it stays until it is closed: it has to be read before any work is done here.
    announce([unsavedNotice() + DETAIL + String(error)], warnings);
    return;
  }
  announce(isBrowserPreview() || isBrowserGuest() ? [uiText("Este workspace fica salvo apenas neste navegador. Exporte um ZIP para manter uma cópia.")] : [], await openWith(idb, init));
  await rememberOpened({ kind: 'browser', namespace: null }, LEGACY_WORKSPACE);
  if (migrated) clearSnapshot();
}

/**
 * `init` for a remembered folder: one that lost `.arch/strukt.json` (e.g. a git branch without it) is
 * reported, never silently given the example or the scratch diagram (that would plant files in the repo).
 */
const workspaceGone = (handle: DirHandleLike) => (): WorkspaceData => {
  throw new Error(uiText("A pasta “{0}” não tem mais um workspace do Joinlet (.arch/strukt.json).", [handle.name]));
};

/** `done`: what to say once the folder is open (merged with any load warning). */
async function openFolder(handle: DirHandleLike, init: () => WorkspaceData, done?: string, id?: string): Promise<void> {
  // The adapter and the project list share one id, so what a reload leaves unwritten is found again.
  const projectId = id ?? crypto.randomUUID();
  const warnings = await openWith(createFolderAdapter(handle, projectId), init);
  folder = handle;
  const messages = done ? [done] : [];
  // The workspace is already open and 'ready': remembering it for next time is best-effort, never
  // a reason to flip a working app back to 'failed'.
  try {
    await saveBackendChoice({ kind: 'folder', handle });
  } catch {
    messages.push(uiText("Não foi possível lembrar a escolha de armazenamento."));
  }
  announce(messages, warnings);
  await rememberOpened({ kind: 'folder', handle }, projectId);
}

/**
 * Dev only (`?mock`, `?mock=<slug>` opens that diagram, `?mock=reset` starts over): ready diagrams for UI work, saved
 * like any workspace in this browser, in their own space (never listed with the visitor's projects).
 */
async function openMock(slug: string): Promise<void> {
  const { mockWorkspace } = await import('../samples/mock');
  folder = null;
  const storage = createIdbAdapter('joinlet-dev-mock');
  if (slug === 'reset') for (const path of await storage.list()) await storage.remove(path);
  await openWith(storage, mockWorkspace);
  const diagrams = workspace.store.getState().data?.diagrams;
  if (slug && diagrams && Object.hasOwn(diagrams, slug)) {
    await workspace.openDiagram(slug);
    requestFit();
  }
}

export async function signInToCloud(): Promise<void> {
  await flushCodeEdits();
  await workspace.flush();
  const url = new URL(location.href);
  url.searchParams.set('account', 'login');
  url.searchParams.delete('workspace');
  location.assign(url.href);
}

/** This same address, in this browser's own workspace. */
function localAddress(): string {
  const url = new URL(location.href);
  url.searchParams.set('account', 'local');
  url.searchParams.delete('workspace');
  return url.href;
}

export function continueWithoutAccount(): void {
  location.assign(localAddress());
}

async function openBrowserGuest(): Promise<void> {
  setBrowserGuest(true);
  catalogStore.setState({ cloud: false });
  acceptAccessPlan({ plan: { id: 'free-beta' }, accountPlan: { id: 'free-beta' } });
  let catalog = null;
  try { catalog = await loadCatalog(); }
  catch (error) {
    catalogStore.setState({ available: false });
    if (reason(error).includes(uiText("lista de projetos está inválida"))) throw error;
  }
  let active = catalog?.entries.find(entry => entry.id === catalog.activeId);
  // A post's link opens in this browser's own workspace, never in a folder of the person's.
  if (active?.location.kind === 'folder' && arriving()) active = catalog?.entries.find(entry => entry.location.kind === 'browser');
  if (active?.location.kind === 'folder' && !(await hasPermission(active.location.handle))) {
    folder = active.location.handle;
    bootStore.setState({ phase: { kind: 'needs-permission', folder: folder.name } });
  } else if (active?.location.kind === 'folder' || active?.location.kind === 'browser') await openRegisteredWorkspace(active.id);
  else await openBrowser();
}

/** "Tentar de novo": the opening screen comes back, so that the person sees it trying. */
export function bootAgain(): Promise<void> {
  bootStore.setState({ phase: { kind: 'loading' } });
  return bootWorkspace();
}

/** Picks the storage remembered from the last session (spec §9: folder via File System Access, else IndexedDB). */
export async function bootWorkspace(): Promise<void> {
  setBrowserGuest(false);
  const preview = isBrowserPreview();
  const hosted = isHostedApp();
  const optional = hosted && allowsOptionalLogin();
  const query = new URLSearchParams(location.search);
  // All that a post's link needs, asked for together: one thing after the other is a round trip to the server each.
  const post = query.get('post');
  if (post !== null) {
    askForPost(post);
    void Promise.all([import('../app/PostLink'), import('./catalogStorage'), import('./repositoryEvents'), import('./projects')]).catch(() => {});
  }
  let opening: RemoteSession | null = null;
  // The server held a new invite back (`#join=`): what was typed under the current one is shown first.
  const held = new URLSearchParams(location.hash?.slice(1)).get('join');
  if (held && /^\/join(\/|\?token=)[\w-]+$/.test(held)) {
    const next = `${held}${held.includes('?') ? '&' : '?'}go=1`;
    if (hasSavedText()) bootStore.setState({ phase: { kind: 'before-invite', next } });
    else location.replace(next);
    return;
  }
  try {
    if (import.meta.env.DEV && query.has('mock')) return await openMock(query.get('mock') ?? '');
    if (optional && query.get('account') === 'local') return await openBrowserGuest();
    // Sent here by an agent's authorization page: sign in (or be signed in already), then go back to it.
    const agent = hosted && !preview ? agentReturn() : null;
    if (agent) {
      if ((await fetch('/api/auth/me', { credentials: 'same-origin' })).ok) location.replace(agent.consent);
      else bootStore.setState({ phase: { kind: 'needs-remote-auth', mcpUrl: `${location.origin}/mcp` } });
      return;
    }
    const remote = preview ? null : await remoteSession();
    if (remote?.kind === 'login') {
      // A tab that was signed in until now (the session expired) asks to sign in again, never a blank local workspace.
      if (optional && query.get('account') !== 'login' && !query.has('workspace') && !readPlace('session')) return await openBrowserGuest();
      bootStore.setState({ phase: { kind: 'needs-remote-auth', mcpUrl: remote.mcpUrl } });
      return;
    }
    // An invite to someone else's workspace, valid or ended, is no account: a post's link opens in the person's own browser instead.
    if (optional && arriving() && (remote?.kind === 'ended' || (remote?.kind === 'ready' && remote.session.owner === false))) {
      location.replace(localAddress());
      return;
    }
    if (remote?.kind === 'ended') {
      bootStore.setState({ phase: { kind: 'failed', message: remote.message, remote: true, denied: true } });
      return;
    }
    if (remote?.kind === 'denied') {
      bootStore.setState({ phase: { kind: 'failed', message: uiText("A conta em uso neste navegador não tem acesso a este workspace."), remote: true, denied: true } });
      return;
    }
    if (remote?.kind === 'ready') {
      opening = remote.session;
      // For a reload after the session expired: this tab was signed in.
      writePlace('session', true);
      if (optional && query.has('account')) { const url = new URL(location.href); url.searchParams.delete('account'); history.replaceState(null, '', url.href); }
      // The session already carries the plan; only a host that sends none (a shared link) is asked.
      if (remote.session.beta) acceptAccessPlan(remote.session.beta);
      else await loadAccessPlan('/api/remote/plan');
      // The shared diagram stays locked until the bridge mounts: fetch its chunk while the workspace loads.
      void import('../app/CollaborationBridge').catch(() => {});
      // Joinlet Cloud has nothing to initialise; a repository session may still need its `.arch/`.
      const conflicts = remote.session.mode === 'cloud' ? [] : await initializeRemote(remote.session);
      folder = null;
      sharedSession = remote.session;
      catalogStore.setState({cloud:remote.session.mode==='cloud'&&remote.session.owner===true});
      // The invite may be revoked or expire while this tab is open: the workspace turns read-only and says why.
      // `LiveNotices` shows why; this only stops the editing.
      setAccessEndedHandler(() => enforceViewOnly(diagramStore));
      if (remote.session.readOnly) enforceViewOnly(diagramStore);
      const remoteAdapter = createRemoteAdapter(remote.session);
      const warnings = await openWith(remoteAdapter, () => {
        throw new Error(uiText("O workspace remoto não existe no GitHub."));
      });
      // The list of items is one file every guest writes: keep this sidebar in step with the others'.
      setManifestSync(createManifestSync(remoteAdapter, { apply: (update) => workspace.applyRemoteManifest(update), say: showToast }));
      announce([remote.session.mode === 'cloud' ? uiText('Workspace salvo no Joinlet Cloud.') : remote.session.mode === 'lan' ? uiText("Workspace compartilhado na rede local.") : uiText("Workspace conectado ao GitHub: {0}.", [remote.session.repo]), ...(conflicts.length ? [uiText("Confira a configuração MCP existente: {0}.", [conflicts.join(', ')])] : [])], warnings);
      // An invite copied on an item ("#open=diagram/api") lands the guest there, beside the person who shared it.
      const linked = location.hash.startsWith('#open=') ? linkedItem(location.hash, workspace.store.getState().data!) : null;
      if (location.hash.startsWith('#open=')) history.replaceState(null, '', location.pathname + location.search);
      if (linked) void import('./actions').then((actions) => actions.openItem(linked.kind, linked.slug));
      if(catalogStore.getState().cloud)await loadCatalog().catch(error=>catalogStore.setState({error:reason(error),available:false}));
      return;
    }
    if (hosted) {
      throw new Error(uiText("O servidor remoto do Joinlet está indisponível. Tente novamente em instantes."));
    }
    if (preview) acceptAccessPlan({ plan: { id: 'free-beta' }, accountPlan: { id: 'free-beta' } });
    else await loadAccessPlan('/api/plan', false, SELF_HOSTED_PLAN);
    const requestedConnection = new URLSearchParams(location.search).get('connection');
    if(requestedConnection) {
      for(let attempt=0;attempt<240;attempt++) {
        const response=await fetch(`/api/repositories/${encodeURIComponent(requestedConnection)}`);
        if(!response.ok) break;
        const status=await response.json() as {root?:string;persistedRevision?:string;phase:string;error?:string};
        if(status.persistedRevision&&status.root) { await fetch(`/api/repositories/${encodeURIComponent(requestedConnection)}/open`,{method:'POST',headers:{'content-type':'application/json'},body:'{}'}); await openConnectedRepositoryNow(status.root); return; }
        if(status.phase==='error'||status.phase==='conflict')throw Error(status.error ? await fromServer(status.error) : 'Repository initialization failed.');
        await new Promise(done=>setTimeout(done,500));
      }
    }
    let catalog = null;
    try { catalog = await loadCatalog(); }
    catch (error) {
      catalogStore.setState({ available: false });
      if (reason(error).includes(uiText("lista de projetos está inválida"))) throw error;
    }
    if (catalog?.activeId) {
      const active = catalog.entries.find((entry) => entry.id === catalog.activeId);
      if (active?.location.kind === 'folder' && !(await hasPermission(active.location.handle))) {
        folder = active.location.handle;
        bootStore.setState({ phase: { kind: 'needs-permission', folder: folder.name } });
        return;
      }
      await openRegisteredWorkspace(catalog.activeId);
      await resumeOwnedCollaboration();
      return;
    }
    const choice = await loadBackendChoice();
    if (choice.kind === 'folder') {
      if (await hasPermission(choice.handle)) return await openFolder(choice.handle, workspaceGone(choice.handle));
      folder = choice.handle;
      bootStore.setState({ phase: { kind: 'needs-permission', folder: choice.handle.name } });
      return;
    }
    await openBrowser();
    let remembered: string | null | undefined;
    try { remembered = globalThis.localStorage?.getItem('strukt:repo'); } catch { /* A browser that blocks its storage remembers none. */ }
    if (remembered) {
      try { await connectRepository(remembered, { allowInitialize: false }); }
      catch {
        // Keep the unavailable legacy destination discoverable without targeting it from GitHub.
        try {
          await updateCatalog((current) => {
            if (current?.entries.some((entry) => entry.location.kind === 'repository' && entry.location.root === remembered)) return current;
            return { version: 1, activeId: current?.activeId ?? null, entries: [...(current?.entries ?? []), {
              id: crypto.randomUUID(), name: remembered.split(/[\\/]/).filter(Boolean).at(-1) ?? uiText("Repositório"),
              location: { kind: 'repository', root: remembered }, createdAt: Date.now(), lastOpenedAt: 0,
            }] };
          });
        } catch { /* The original storage choice stays recoverable in localStorage. */ }
        await resetProjectContext();
        try { globalThis.localStorage?.setItem('strukt:repo', remembered); } catch { /* Catalog registration already attempted. */ }
      }
    }
  } catch (err) {
    // A GitHub repository or Cloud workspace that cannot open must not trap its owner on this screen.
    const exits = opening && opening.owner !== false && !opening.readOnly ? { csrf: opening.csrf, ...(opening.mode === undefined ? { repo: opening.repo } : {}) } : undefined;
    bootStore.setState({ phase: { kind: 'failed', message: uiText("Não foi possível abrir o workspace: {0}", [reason(err)]), remote: hosted, ...(exits ? { exits } : {}) } });
  }
}

/** Makes the connected repository's .arch/ the editor's live workspace. */
export function connectRepository(dir: string, options: { allowInitialize?: boolean } = {}): Promise<{ changed: string[]; conflicts: string[]; initialized: boolean }> {
  return changeProject(() => connectRepositoryNow(dir, options));
}

export async function connectRepositoryNow(dir: string, options: { allowInitialize?: boolean; projectId?: string; quiet?: boolean } = {}): Promise<{ changed: string[]; conflicts: string[]; initialized: boolean }> {
  const native=await fetch('/api/repositories/open',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({dir})}).catch(()=>null);
  if(native?.ok) { const result=await native.json() as {root:string}; await openConnectedRepositoryNow(result.root,options.projectId); return {changed:[],conflicts:[],initialized:false}; }
  if(native && native.headers.get('content-type')?.includes('application/json') && ![404,503].includes(native.status)) {const result=await native.json().catch(()=>({}));throw Error(result.error ? await fromServer(result.error) : uiText("Falha ao acessar o repositório."));}
  const catalog = catalogStore.getState().catalog;
  const previous = catalog?.entries.find((entry) => entry.id === catalogStore.getState().activeId)?.location;
  const connect = async (files?: Record<string, string>) => {
    const response = await fetch('/api/git/connect', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dir, ...(files ? { files } : {}) }),
    }).catch(() => { throw new Error(uiText("Servidor local indisponível. Inicie o app com bun run dev.")); });
    const result = await response.json() as { repo?: { root: string }; changed?: string[]; conflicts?: string[]; initialized?: boolean; needsInit?: boolean; root?: string; error?: string };
    return { response, result };
  };
  let { response, result } = await connect();
  if (response.status === 409 && result.needsInit) {
    if (options.allowInitialize === false) throw new Error(uiText("O repositório ainda não tem .arch/strukt.json."));
    if (!window.confirm(uiText("O repositório “{0}” ainda não tem um workspace do Joinlet. Copiar o workspace atual para .arch/?", [result.root ?? dir]))) {
      throw new Error(uiText("Conexão cancelada. Nenhum arquivo foi criado."));
    }
    await flushCodeEdits();
    await workspace.flush();
    if (!workspace.store.getState().data) throw new Error(uiText("Nenhum workspace aberto para copiar."));
    const storage = workspace.storage();
    const files = { ...(storage ? await extraFiles(storage) : {}), ...workspace.files() };
    ({ response, result } = await connect(files));
  }
  if (!response.ok || !result.repo) throw new Error(result.error ? await fromServer(result.error) : uiText("Não foi possível conectar o repositório."));
  const root = result.repo.root;
  const existing = catalog?.entries.find(entry => entry.location.kind === 'repository' && entry.location.root === root);
  const projectId = options.projectId ?? existing?.id ?? (result.initialized ? catalogStore.getState().activeId ?? undefined : undefined);
  try {
    if (!projectId) assertBetaGrowth('workspaces', catalog?.entries.length ?? 0, (catalog?.entries.length ?? 0) + 1);
  } catch (error) {
    if (previous?.kind === 'repository') await fetch('/api/git/connect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dir: previous.root }) });
    else await leaveRepository(root);
    throw error;
  }
  if (workspace.storage()?.label !== `${root}/.arch`) {
    let warnings: string[];
    try { warnings = await openWith(createRepositoryAdapter(root), () => { throw new Error(uiText("O repositório não tem um workspace do Joinlet.")); }); }
    catch (error) {
      if (previous?.kind === 'repository') await fetch('/api/git/connect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dir: previous.root }) }).catch(() => {});
      else await leaveRepository(root);
      throw error;
    }
    requestFit();
    announce(options.quiet ? [] : [uiText("Workspace conectado a {0}/.arch.", [root])], warnings);
  }
  folder = null;
  await rememberOpened({ kind: 'repository', root }, projectId);
  await resetProjectContext(root);
  return { changed: result.changed ?? [], conflicts: result.conflicts ?? [], initialized: result.initialized === true };
}

/**
 * Initializes (if needed) and opens a local computer folder (git or non-git) via the local server,
 * then automatically opens the Project SDK setup modal when `.arch/` was just initialized or has no diagrams.
 */
export function openLocalProject(dir: string, options: { name?: string; openSdk?: boolean } = {}): Promise<{ root: string; name: string; initialized: boolean; isGit: boolean; diagramCount: number }> {
  return changeProject(async () => {
    const response = await fetch('/api/project/init', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dir, ...(options.name?.trim() ? { name: options.name.trim() } : {}) }),
    }).catch(() => { throw new Error(uiText("Servidor local indisponível. Inicie o app com bun run dev.")); });
    const result = await response.json() as { ok?: boolean; root?: string; name?: string; initialized?: boolean; isGit?: boolean; diagramCount?: number; error?: string };
    if (!response.ok || !result.ok || !result.root) {
      throw new Error(result.error ? await fromServer(result.error) : uiText("Não foi possível inicializar a pasta do projeto."));
    }
    const root = result.root;
    const catalog = catalogStore.getState().catalog;
    const existing = catalog?.entries.find((entry) => entry.location.kind === 'repository' && entry.location.root === root);
    const projectId = existing?.id;
    if (!projectId) assertBetaGrowth('workspaces', catalog?.entries.length ?? 0, (catalog?.entries.length ?? 0) + 1);
    if (workspace.storage()?.label !== `${root}/.arch`) {
      const warnings = await openWith(createRepositoryAdapter(root), () => { throw new Error(uiText("O repositório não tem um workspace do Joinlet.")); });
      requestFit();
      announce([result.initialized ? uiText("Projeto inicializado em {0}/.arch.", [root]) : uiText("Workspace conectado a {0}/.arch.", [root])], warnings);
    }
    folder = null;
    await rememberOpened({ kind: 'repository', root }, projectId);
    await resetProjectContext(root);
    catalogStore.setState({ open: false, creating: false });
    const name = result.name ?? root.split('/').at(-1) ?? 'Projeto';
    const initialized = result.initialized === true;
    const diagramCount = result.diagramCount ?? 0;
    if (options.openSdk !== false && (initialized || diagramCount === 0)) {
      openProjectSdk({ root, name, initialized, diagramCount });
    }
    return { root, name, initialized, isGit: result.isGit === true, diagramCount };
  });
}

/** Join the owner's room through the same-origin local relay, retaining all local app services. */
export async function joinOwnedCollaboration(root: string): Promise<void> {
  if (sharedSession?.owner) return;
  await workspace.prepareSwitch();
  const response = await fetch('/api/share/live/remote/session');
  if (!response.ok) throw new Error(uiText("Não foi possível entrar na colaboração."));
  const session = await response.json() as RemoteSession;
  if (!session.repo || !session.csrf) throw new Error(uiText("Resposta inválida do servidor."));
  session.owner = true;
  session.apiBase = '/api/share/live';
  const next = createRemoteAdapter(session);
  try {
    await openWith(next, () => { throw new Error(uiText("Workspace compartilhado indisponível.")); });
    sharedSession = session;
    bootStore.setState({ phase: { kind: 'ready' } });
    setManifestSync(createManifestSync(next, { apply: update => workspace.applyRemoteManifest(update), say: showToast }));
    sessionStorage.setItem('joinlet:owned-share', root);
  } catch (error) { sharedSession = null; throw error; }
}

export async function leaveOwnedCollaboration(root: string): Promise<void> {
  if (!sharedSession?.owner) return;
  (await import('./collaboration')).closeCollaborationClients();
  sharedSession = null;
  setManifestSync(null);
  sessionStorage.removeItem('joinlet:owned-share');
  await openWith(createRepositoryAdapter(root), () => { throw new Error(uiText("Workspace compartilhado indisponível.")); });
}

async function resumeOwnedCollaboration(): Promise<void> {
  const catalog = catalogStore.getState();
  const entry = catalog.catalog?.entries.find(entry => entry.id === catalog.activeId);
  const root = entry?.location.kind === 'repository' ? entry.location.root : null;
  if (!root || workspace.storage()?.label !== `${root}/.arch`) return;
  catalogStore.setState({ busy: true });
  try {
    const response = await fetch('/api/share').catch(() => null);
    const status = response?.ok ? await response.json().catch(() => null) : null;
    if (status?.active && status.root === root) await joinOwnedCollaboration(root);
    else sessionStorage.removeItem('joinlet:owned-share');
  } finally { catalogStore.setState({ busy: false }); }
}

/** "Reabrir pasta": the permission prompt needs this click. */
export async function reopenFolder(): Promise<void> {
  if (!folder) return;
  try {
    if (!(await requestPermission(folder))) {
      showToast(folderPermissionMessage());
      return;
    }
    const active = catalogStore.getState().catalog?.entries.find((entry) => entry.id === catalogStore.getState().catalog?.activeId);
    await openFolder(folder, workspaceGone(folder), undefined, active?.location.kind === 'folder' ? active.id : undefined);
  } catch (err) {
    showToast(uiText("Não foi possível abrir a pasta: {0}", [folderError(err)]));
  }
}

export async function switchToBrowserStorage(): Promise<void> {
  try {
    if (catalogStore.getState().catalog?.entries.some((entry) => entry.id === LEGACY_WORKSPACE)) {
      await openRegisteredWorkspace(LEGACY_WORKSPACE);
      return;
    }
    await saveBackendChoice({ kind: 'indexeddb' });
    await openBrowser();
  } catch (err) {
    showToast(uiText("Não foi possível abrir o workspace: {0}", [reason(err)]));
  }
}

workspace.store.subscribe((state, previous) => {
  if (!state.data || state.source !== previous.source || (state.data.manifest.name === previous.data?.manifest.name && state.data.manifest.logo === previous.data?.manifest.logo)) return;
  const activeId = catalogStore.getState().activeId;
  if (!activeId) return;
  if(catalogStore.getState().cloud) {
    void workspace.flush().then(()=>loadCatalog()).catch(()=>catalogStore.setState({error:uiText('O nome foi salvo no workspace, mas não foi atualizado na lista de projetos.')}));
    return;
  }
  void updateCatalog((catalog) => catalog ? { ...catalog, entries: catalog.entries.map((entry) => entry.id === activeId ? { ...entry, name: state.data!.manifest.name, logo: state.data!.manifest.logo } : entry) } : { version: 1, activeId: null, entries: [] })
    .catch(() => catalogStore.setState({ error: uiText("O nome foi salvo no workspace, mas não foi atualizado na lista de projetos.") }));
});

/** The files of a folder's `.arch` that a cloud workspace can hold, or `null` when it has none. */
/** Names the Joinlet keeps in `.arch`: anything else (hidden files, editor leftovers) would get the whole save refused. */
export const isFolderArchPath = (path: string): boolean => !/(^|\/)\./.test(path) &&
  /^((strukt|strukt\.schema|board|evidence|model|concerns|assistants|library|repository|repository-state|sources|sync)\.json|diagrams\/[A-Za-z0-9][\w-]*\.(strukt|layout|flows|perspectives)\.json|docs\/[A-Za-z0-9][\w-]*\.md|sketches\/[A-Za-z0-9][\w-]*\.excalidraw|context\/[\w./-]+\.(md|txt|json))$/.test(path);
async function readFolderArch(arch: StorageAdapter): Promise<Record<string, string> | null> {
  if ((await arch.read('strukt.json')) === null) return null;
  const files: Record<string, string> = {};
  for (const path of await arch.list()) {
    if (!isFolderArchPath(path)) continue;
    const text = await arch.read(path);
    if (text !== null) files[path] = text;
  }
  return files;
}

async function analyzeFolder(request: AnalyzeRequest, onProgress: (progress: AnalyzeProgress) => void = () => {}): Promise<Extract<AnalyzeReply, { changes: unknown }>> {
  const worker = new Worker(new URL('./analyzeFolder.worker.ts', import.meta.url), { type: 'module' });
  const reply = await new Promise<AnalyzeReply>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<AnalyzeMessage>) => { if ('progress' in data) onProgress(data.progress); else resolve(data); };
    worker.onerror = (event) => reject(new Error(uiText('Não foi possível analisar a pasta.') + (event.message ? DETAIL + event.message : '')));
    worker.postMessage(request);
  }).finally(() => worker.terminate());
  if ('error' in reply) throw Object.assign(new Error(reply.error), { name: reply.name });
  return reply;
}

function sayUnreadable(paths: string[]): void {
  if (paths.length) showToast(uiText('Não foi possível ler: {0}. O resto foi analisado; confira as permissões e escolha a pasta de novo.', [`${paths.slice(0, 5).join(', ')}${paths.length > 5 ? ` (+${paths.length - 5})` : ''}`]));
}

/** "Escolher pasta do projeto": analyzes the folder in this browser and saves the result in the open workspace. Returns the files read. */
export async function importFolderArchitecture(handle: DirHandleLike, onProgress: (progress: AnalyzeProgress) => void = () => {}): Promise<number> {
  for (;;) {
    try {
      return await importOnce(handle, onProgress);
    } catch (error) {
      if (!isOffline(error)) throw new Error(folderError(error));
      // The connection dropped: say so, and carry on by itself when it is back.
      showToast(folderError(error));
      await new Promise<void>((online) => (globalThis.navigator.onLine ? setTimeout(online, 3_000) : window.addEventListener('online', () => online(), { once: true })));
    }
  }
}

async function importOnce(handle: DirHandleLike, onProgress: (progress: AnalyzeProgress) => void): Promise<number> {
  await workspace.flush();
  const target = adapter, data = workspace.store.getState().data;
  if (!target || !data) throw new Error(uiText('Abra um workspace antes de escolher a pasta.'));
  const current: Record<string, string> = {};
  // A cloud workspace answers all of it in one request (`snapshot`), besides the list of files.
  const read = (await target.snapshot?.()) ?? ((path: string) => target.read(path));
  await Promise.all((await target.list()).map(async (path) => {
    if (path.startsWith('versions/') || path.startsWith('comments/') || path.endsWith('.bak')) return;
    const text = await read(path);
    if (text !== null) current[path] = text;
  }));
  // A project that already has its `.arch` brings it along: an untouched workspace starts from it instead of being redrawn.
  const untouched = !Object.keys(data.docs).length && !Object.keys(data.sketches).length && Object.values(data.diagrams).every((diagram) => !Object.keys(diagram.model.elements).length);
  const seed = untouched ? await readFolderArch(createFolderAdapter(handle)) : null;
  const gitConfig = await handle.getDirectoryHandle('.git').then((git) => git.getFileHandle('config')).then(async (file) => (await file.getFile()).text(), () => '');
  // Everything it needs to download belongs to the worker: a script of the page that did not arrive is not asked for again until a reload.
  const reply = await analyzeFolder({ folder: handle, current, seed, name: data.manifest.name, locale: getLocale(), gitConfig }, onProgress);
  if (!reply.files && !seed) throw new Error(uiText('Nenhum arquivo de código ou documento foi reconhecido nessa pasta.'));
  // Edits made while the analysis ran reach storage first, so the write below refuses to go over them.
  onProgress({ phase: 'save', completed: 0, total: 0 });
  await workspace.flush();
  await writeBatch(target, reply.changes);
  // Another workspace was opened meanwhile: the result is saved, leave this screen alone.
  if (adapter !== target) return reply.files;
  await workspace.reload();
  if (Object.hasOwn(workspace.store.getState().data?.diagrams ?? {}, 'repository')) {
    await workspace.openDiagram('repository');
    requestFit();
  }
  sayUnreadable(reply.unreadable);
  return reply.files;
}

/**
 * A project with code and no `.arch`: draws it on screen from memory, then asks before writing anything into the
 * folder. Returns `null` when the folder has nothing to draw, `false` when the person says no.
 */
async function drawProject(handle: DirHandleLike, target: StorageAdapter): Promise<boolean | null> {
  if (typeof Worker === 'undefined') return null;
  showToast(uiText('Lendo e analisando a pasta…'));
  const reply = await analyzeFolder({ folder: handle, current: {}, seed: null, name: handle.name, locale: getLocale(), gitConfig: '' });
  if (!reply.files) return null;
  const drawn = createMemoryAdapter(Object.fromEntries(reply.changes.flatMap(({ path, text }) => (text === null ? [] : [[path, text]]))), uiText('Prévia (nada gravado)'));
  const previous = { adapter, folder };
  await openWith(drawn, () => newWorkspace(handle.name));
  await workspace.openDiagram('repository').catch(() => {});
  requestFit();
  // Let the drawing reach the screen before the question covers it.
  await new Promise((painted) => setTimeout(painted, 600));
  if (window.confirm(uiText('Esta é a arquitetura de “{0}”, lida de {1} arquivos. Criar {2} na pasta para guardá-la? Nenhum outro arquivo é alterado.', [handle.name, reply.files, target.label]))) {
    await writeFiles(target, await readFiles(drawn, () => true));
    sayUnreadable(reply.unreadable);
    return true;
  }
  if (previous.adapter) await openWith(previous.adapter, () => newWorkspace(handle.name), previous.folder);
  return false;
}

/** "Abrir pasta…": opens `<pasta>/.arch`; a project without one is drawn first, an empty folder can take a copy. */
export async function openFolderPicker(): Promise<void> {
  try {
    if(await (await import('./openRepositoryFolder')).openRepositoryFolder())return;
    if (!canPickFolder()) {
      const { message, signIn } = folderUnavailable({ preview: isBrowserPreview(), guest: isBrowserGuest(), hosted: isHostedApp() });
      showToast(message, signIn ? { label: uiText('Entrar na conta'), run: () => void signInToCloud().catch(err => showToast(reason(err))) } : undefined);
      return;
    }
    const handle = await pickFolder();
    if (!handle) return;
    if (!(await requestPermission(handle))) {
      showToast(folderPermissionMessage());
      return;
    }
    await changeProject(async () => {
      const catalog = catalogStore.getState().catalog;
      const activeId = catalogStore.getState().activeId;
      const previous = catalog?.entries.find((entry) => entry.id === activeId)?.location;
      const target = createFolderAdapter(handle);
      const current = workspace.store.getState().data;
      const empty = (await target.read('strukt.json')) === null;
      // The browser's first workspace stays listed as it is; any other one moves into an empty folder, as before.
      let projectId = empty && activeId !== LEGACY_WORKSPACE ? activeId ?? undefined : undefined;
      // Text still waiting for the folder a project is in must not follow it into another one.
      if (projectId && hasStash(projectId)) projectId = undefined;
      for (const entry of catalog?.entries ?? []) if (entry.location.kind === 'folder' && (entry.location.handle === handle || await handle.isSameEntry?.(entry.location.handle))) projectId = entry.id;
      const entries = catalog?.entries ?? [];
      if (!projectId) assertBetaGrowth('workspaces', workspaceCount(entries), workspaceCount([...entries, { id: '', location: { kind: 'folder', handle } }]));
      if (empty) {
        const drawn = await drawProject(handle, target);
        if (drawn === false) return;
        if (drawn === null) {
          if (!current || !window.confirm(uiText("A pasta “{0}” não tem um workspace do Joinlet. Copiar o workspace atual para {1}?", [handle.name, target.label]))) return;
          if (adapter) await writeFiles(target, await extraFiles(adapter));
        }
      }
      await openFolder(handle, () => workspace.store.getState().data!, uiText("Workspace aberto em {0}.", [target.label]), projectId);
      await leaveRepository(previous?.kind === 'repository' ? previous.root : undefined);
      await resetProjectContext();
      catalogStore.setState({ open: false });
    });
  } catch (err) {
    showToast(uiText("Não foi possível abrir a pasta: {0}", [folderError(err)]));
  }
}

/** Folder writes that fail for lack of permission need a click to ask again before retrying. */
export async function retrySave(): Promise<void> {
  try {
    if (adapter?.kind === 'folder' && folder && !(await hasPermission(folder))) await requestPermission(folder);
    await workspace.retrySave();
  } catch (err) {
    showToast(reason(err));
  }
}

export async function exportZip(): Promise<void> {
  const captured=journey.token();
  try {
    const data = workspace.store.getState().data;
    if (!data) return;
    await workspace.flush();
    // A storage that does not answer leaves out what is only there: a copy of what is on screen is better than none.
    let missing = '';
    const extra = adapter ? await extraFiles(adapter).catch((error: unknown) => { missing = reason(error); return {}; }) : {};
    const { zipFiles } = await import('@strukt/workspace/zip'); // fflate loads on the first zip
    downloadBlob(new Blob([zipFiles({ ...extra, ...workspace.files() })], { type: 'application/zip' }), `${slugify(data.manifest.name)}.zip`);
    if (missing) { showToast(uiText('O .zip foi baixado sem as versões e os comentários. {0}', [missing])); return; }
    journey.complete('backup',captured);
    trackAnalytics('export_generated', false, { format: 'zip' });
  } catch (err) {
    trackAnalytics('export_failed', false, { format: 'zip' });
    showToast(reason(err));
  }
}

/** Replaces the current workspace with the one in a .zip (validated before anything is touched). */
export async function importZip(file: File): Promise<void> {
  try {
    const { unzipFiles } = await import('@strukt/workspace/zip');
    const files = unzipFiles(new Uint8Array(await file.arrayBuffer()));
    const incoming = await loadWorkspace(createMemoryAdapter(files));
    if (!incoming) {
      showToast(uiText("O .zip não tem um workspace do Joinlet."));
      return;
    }
    const current = workspace.store.getState().data;
    if (!current || !adapter) return;
    assertBetaGrowth('diagrams', current.manifest.diagrams.length, incoming.data.manifest.diagrams.length);
    if (!window.confirm(uiText("O conteúdo do workspace “{0}” será substituído pelo do ZIP (“{1}”). Para manter os dois, cancele e crie um workspace novo antes de importar. Substituir?", [current.manifest.name, incoming.data.manifest.name]))) return;
    // A version comparison locks the diagram store the same way, but it is not the AI lock below: end
    // it first, so only a real pending AI draft still refuses the import.
    versionStore.getState().stopCompare();
    // A diagram behind a shared document waits for its room for as long as it is not on screen: not a pending draft.
    const lock = diagramStore.getState().readOnly;
    if (lock && lock !== COLLAB_WAITING_LOCK) {
      showToast(uiText("Aplique ou descarte a proposta da IA antes de importar."));
      return;
    }
    const target = adapter;
    // Only the files the imported workspace owns (plus `.strukt.json` backups), its versions/context and the
    // legacy `.strukt` files of an old zip (migrated when the workspace opens) — losing versions or context on
    // import would silently drop history and leave stale agent context behind — reach the storage; everything
    // else (`notes.txt`, `__MACOSX/…`, an unsafe path `unzipFiles` already dropped) is junk. Raw text is kept,
    // so version/context files survive the import byte-for-byte.
    const owned = Object.keys(workspaceFiles(incoming.data));
    const keep = new Set([
      ...owned,
      ...owned.filter((p) => p.endsWith(".strukt.json")).map((p) => `${p}.bak`),
      ...Object.keys(files).filter((p) => p.endsWith('.strukt') || p.endsWith('.strukt.bak')),
      ...Object.keys(files).filter((p) => p.startsWith(`${VERSIONS_DIR}/`) || p.startsWith(`${CONTEXT_DIR}/`) || parseCommentsPath(p) !== null),
    ]);
    const imported = Object.fromEntries(Object.entries(files).filter(([p]) => keep.has(p)));
    // Everything that can fail (unzip, parse, confirm, the lock check) already happened above; only
    // now do we touch the live workspace. `open()` (Task 6) swaps in the new data only once it has
    // loaded back from `target`, so a failure past this point leaves the current workspace live.
    await workspace.flush();
    if (target.batch) {
      // Cloud: one transaction over what the host holds now. A file never read here has no `expected`, and writing
      // one by one stops halfway; this way the open workspace is either replaced whole or left as it was.
      const read = (await target.snapshot?.()) ?? ((path: string) => target.read(path));
      const changes = [];
      for (const path of new Set([...await target.list(), ...Object.keys(imported)])) {
        changes.push({ path, text: Object.hasOwn(imported, path) ? imported[path]! : null, expected: await read(path) });
      }
      await target.batch(changes, { exact: true });
      announce([], await openWith(target, () => incoming.data));
      requestFit();
      return;
    }
    let swapped = false;
    try {
      await replaceFiles(target, imported);
      announce([], await openWith(target, () => incoming.data));
      swapped = true;
    } catch (err) {
      // Still on the previous workspace, but `target` may hold imported files: write the live workspace back.
      if (!swapped) await workspace.rewriteAll();
      throw err;
    }
    requestFit();
  } catch (err) {
    showToast(reason(err));
  }
}

/** Confirmed durable saves leave quietly; pending, failed, unapplied or volatile changes still need protection. */
export function shouldWarnOnUnload(): boolean {
  const state = workspace.store.getState();
  return state.source?.kind === 'memory' || state.save === 'error' || unsentStore.getState().volatile || unsentStore.getState().sync === 'offline' || workspace.hasUnsaved() || hasPendingCodeEdits() || hasUnappliedCodeEdits();
}

export function guardUnsavedChanges(): void {
  // Page lifecycle events cannot await asynchronous saves. Flush opportunistically, but never claim durability.
  const flush = () => {
    // First, synchronously: the async write below may not survive the page.
    workspace.stash();
    void flushCodeEdits().then(() => workspace.flush()).catch(() => {});
  };
  window.addEventListener('beforeunload', (event) => {
    if (!shouldWarnOnUnload()) return;
    flush();
    event.preventDefault();
    event.returnValue = ''; // Safari also requires returnValue for its native confirmation.
  });
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
  });
}

/** Opens an initialized repository, including folders without Git, without importing browser content. */
export function openConnectedRepository(root: string): Promise<void> {
  return changeProject(() => openConnectedRepositoryNow(root));
}
async function openConnectedRepositoryNow(root: string, projectId?: string): Promise<void> {
  const warnings = await openWith(createRepositoryAdapter(root), () => { throw new Error(uiText("O repositório não tem um workspace do Joinlet.")); });
  const catalog=catalogStore.getState().catalog;
  const existing=catalog?.entries.find(entry=>entry.location.kind==='repository'&&entry.location.root===root);
  await rememberOpened({ kind: 'repository', root },projectId??existing?.id);
  await resetProjectContext(root);
  void import('./repositoryEvents').then(m=>m.followRepository(root));
  announce([uiText("Workspace conectado a {0}/.arch.", [root])], warnings);
  catalogStore.setState({ open: false });
}
