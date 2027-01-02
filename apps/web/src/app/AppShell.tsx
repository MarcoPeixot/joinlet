import { trackBetaUsage } from '../settings/betaUsage';
import { uiText } from '../i18n';
import { closeShare, useShare } from '../share/session';
import { CommentsMount } from '../comments/lazy';
import { ReactFlowProvider } from '@xyflow/react';
import { closeTemplateGallery, useTemplateGallery } from '../actions/templates';
import { useLibraryEditor } from '../actions/library';
import { AnimatePresence, m } from 'motion/react';
import { Suspense, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { PanelSkeleton } from '../ui/PanelSkeleton';
import { ChunkBoundary } from '../ui/ChunkBoundary';
import { lazyWithRetry } from '../ui/lazyWithRetry';
import { docSession, useDoc } from '../ai/session';
import { ContextModalMount } from '../context/ContextModalMount';
import { EditorWorkbench } from '../editor/EditorWorkbench';
import { startEditors } from '../editor/session';
import { DiagramEditor } from '../editor/DiagramEditor';
import type { EditorItem } from '../editor/layout';
import { closeSettings, openSettings, useSettings } from '../settings/store';
import { diagramStore } from '../state/appStore';
import { seedPositions } from '../state/seedPositions';
import { SPRING } from '../ui/motion';
import { pristineExamples } from '../workspace/boot';
import { startAnnouncements } from '../ui/announcements';
import { LiveRegion } from '../ui/LiveRegion';
import { Toast } from '../ui/Toast';
import { requestFit, setSidebarWidth, showToast, toggleSidebar, uiStore, useUi } from '../ui/uiStore';
import PaletteHost from '../panels/PaletteHost';
import { ITEM_HASH, openHash } from '../workspace/actions';
import { PanelDivider } from '../ui/PanelDivider';
import { useIsMobile } from '../ui/useBreakpoint';
import { useWorkspace, workspace } from '../workspace/appWorkspace';
import { collaborationSession, useBootPhase } from '../workspace/boot';
import { keepSelection } from './keepSelection';
import { NewVersionNotice } from './NewVersionNotice';
import { useCatalog } from '../workspace/catalog';
import { closeProjectSdk, useProjectSdk } from '../workspace/sdkSession';
import { BootScreen } from './BootScreen';
import { CodeDock } from './CodeDock';
import { useSidebarYield } from './dockLayout';
import { RepositorySyncGate } from './RepositorySyncGate';
import { RightDock } from './RightDock';
import { PageHeading } from './PageHeading';
import { Sidebar, SidebarToggle } from './Sidebar';
import { TopBar } from './TopBar';
import { useSaveKeyGuard } from './useSaveKeyGuard';
import { editorCovered } from './useShortcuts';
import { isBrowserGuest } from '../settings/publicAccess';

/** The Markdown editor (CodeMirror's markdown/html/css/js grammars) only loads when a doc is opened. */
const DocumentEditor = lazyWithRetry(() => import('../editor/DocumentEditor'));
const BoardView = lazyWithRetry(() => import('../board/BoardView').then((m) => ({ default: m.BoardView })));
const SketchView = lazyWithRetry(() => import('../sketch/SketchView').then((m) => ({ default: m.SketchView })));
const DocModal = lazyWithRetry(() => import('../panels/DocModal').then((m) => ({ default: m.DocModal })));
/** Configurações (with the AI and GitHub sections) load the first time the dialog opens, then stay mounted for its exit animation. */
const ChatPanel = lazyWithRetry(() => import('../chat/ChatPanel').then((m) => ({ default: m.ChatPanel })));
const ExternalChangesBanner = lazyWithRetry(() => import('./ExternalChangesBanner').then((m) => ({ default: m.ExternalChangesBanner })));
const RepositoryWatch = lazyWithRetry(() => import('../panels/repositoryWatch').then(m=>({default:m.RepositoryWatch})));
const GithubPanel = lazyWithRetry(() => import('../panels/GithubPanel').then(m=>({default:m.GithubPanel})));
const ShareDialog = lazyWithRetry(() => import('../share/ShareDialog').then((m) => ({ default: m.ShareDialog })));
const DraftOffer = lazyWithRetry(() => import('../auth/DraftOffer').then((m) => ({ default: m.DraftOffer })));
const SettingsModal = lazyWithRetry(() => import('../settings/SettingsModal').then((m) => ({ default: m.SettingsModal })));
const CollaborationBridge = lazyWithRetry(() => import('./CollaborationBridge').then((m) => ({ default: m.CollaborationBridge })));
export const ProjectsView = lazyWithRetry(() => import('../workspace/ProjectsView').then((m) => ({ default: m.ProjectsView })));
const CreateWorkspaceDialog = lazyWithRetry(() => import('../workspace/ProjectsView').then((m) => ({ default: m.CreateWorkspaceDialog })));
const ProjectSdkModal = lazyWithRetry(() => import('../workspace/ProjectSdkModal').then((m) => ({ default: m.ProjectSdkModal })));
const TemplateGallery = lazyWithRetry(() => import('./TemplateGallery').then((m) => ({ default: m.TemplateGallery })));
const WorkspaceLibraryEditor = lazyWithRetry(() => import('../panels/WorkspaceLibraryEditor').then((m) => ({ default: m.WorkspaceLibraryEditor })));

/** The global workspace targets tools at the focused group; each pane owns its visible content. */
function EditorContent({ item, active, group }: { item: EditorItem; active: boolean; group: string }) {
  if (item.kind === 'diagram') return <ChunkBoundary fill><DiagramEditor slug={item.slug} active={active} group={group} /></ChunkBoundary>;
  return <div className="relative h-full w-full overflow-hidden bg-panel" data-editor-content={item.kind} data-active-canvas={active && item.kind === 'board' || undefined}>
    <div className={item.kind === 'board' ? 'absolute inset-0' : 'absolute inset-0 overflow-hidden'}>
      <ChunkBoundary fill><Suspense fallback={<div className="flex h-full items-center justify-center text-muted">{uiText("Carregando o editor…")}</div>}>
        {item.kind === 'doc' && <DocumentEditor slug={item.slug} active={active} group={group} />}
        {item.kind === 'sketch' && <SketchView slug={item.slug} active={active} />}
        {item.kind === 'board' && <BoardView active={active} />}
      </Suspense></ChunkBoundary>
    </div>
    {active && item.kind === 'doc' && <CommentsMount />}
  </div>;
}
function MainView() {
  const view = useWorkspace(s => s.view);
  const presenting = useUi(s => s.presenting);
  return <>
    {view.kind === 'diagram' && !presenting && <CodeDock />}
    <main id="canvas" tabIndex={-1} data-tour="canvas" data-view={view.kind} data-presenting={presenting || undefined} className="sk-editor-frame relative flex min-h-0 min-w-0 flex-1 overflow-hidden outline-none">
      {view.kind === 'board' && !presenting && <TopBar embedded />}
      <PageHeading />
      <EditorWorkbench render={(item, active, group) => <EditorContent item={item} active={active} group={group} />} />
      <Toast />
    </main>
  </>;
}

/** First stop of the Tab order: jumps over the top bar and sidebar straight to the canvas. */
function SkipLink() {
  return (
    <a
      href="#canvas"
      className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-[100] focus:rounded-control focus:bg-panel focus:px-3 focus:py-2 focus:text-body focus:font-medium focus:text-ink focus:shadow-pop"
      onClick={(event) => {
        event.preventDefault();
        document.getElementById('canvas')?.focus();
      }}
    >{uiText("Pular para o canvas")}</a>
  );
}

/** The workspace sidebar folds away (⌘B or the top bar button) and the canvas takes the room. */
/** The chat also lives beside documents, sketches and the board; over a diagram the canvas chrome hosts it. */
function ChatDock() {
  const open = useUi((s) => s.rightPanel === 'chat');
  const onDiagram = useWorkspace((s) => s.view.kind === 'diagram');
  if (!open || onDiagram) return null;
  return (
    <AnimatePresence>
      <ChunkBoundary key="chat" panel="chat"><Suspense fallback={<PanelSkeleton label={"Chat"} />}><ChatPanel /></Suspense></ChunkBoundary>
    </AnimatePresence>
  );
}

/** Publication problems and the repository's changes reach a cloud workspace with the panel closed. */
function CloudRepositoryWatch() {
  if(!useCatalog(state=>state.cloud))return null;
  return <ChunkBoundary panel="github"><Suspense fallback={null}><RepositoryWatch/></Suspense></ChunkBoundary>;
}

/** Repository setup must be reachable from an empty workspace, documents and Overview. */
function RepositoryDock() {
  const open=useUi(state=>state.rightPanel==='github');
  const onDiagram=useWorkspace(state=>state.view.kind==='diagram');
  if(!open||onDiagram)return null;
  return <ChunkBoundary panel="github"><Suspense fallback={<PanelSkeleton label="GitHub"/>}><GithubPanel/></Suspense></ChunkBoundary>;
}

function SidebarDock() {
  const mobile = useIsMobile();
  const savedWidth = useUi(s => s.sidebarWidth);
  const width = mobile ? 260 : savedWidth;
  const [dragging, setDragging] = useState(false);
  const open = useUi((s) => s.sidebarOpen);
  return (
    <>
      {!open && <div className="sk-sidebar-reopen sk-float absolute left-4 top-5 z-40 rounded-panel p-1"><SidebarToggle open={false} /></div>}
      <AnimatePresence initial={false}>
        {open && <button type="button" aria-label={uiText("Fechar barra lateral")} className="absolute inset-0 z-30 bg-(--sk-scrim) sm:hidden" onClick={toggleSidebar} />}
        {open && (
          <m.div
            key="sidebar"
            className="pointer-events-none absolute inset-y-0 left-0 z-40 h-full shrink-0 overflow-hidden sm:relative sm:z-30"
            initial={{ width: 0, opacity: 0 }}
            animate={{ width, opacity: 1 }}
            exit={{ width: 0, opacity: 0 }}
            transition={dragging ? { duration: 0 } : SPRING}
          >
            <Sidebar divider={!mobile && <PanelDivider label={uiText("Redimensionar sidebar")} side="right" value={width} min={220} max={360} initial={260} onChange={setSidebarWidth} onDragging={setDragging} />} />
          </m.div>
        )}
      </AnimatePresence>
    </>
  );
}

export function AppShell() {
  const templatesOpen = useTemplateGallery();
  const libraryEditorOpen = useLibraryEditor((state) => state.request !== null);
  const projectsOpen = useCatalog((s) => s.open);
  const creating = useCatalog((s) => s.creating);
  const changingProject = useCatalog((s) => s.busy);
  const theme = useUi((s) => s.theme);
  const themePref = useUi((s) => s.themePref);
  const reduceMotion = useUi((s) => s.reduceMotion);
  const presenting = useUi((s) => s.presenting);
  const overview = useWorkspace((s) => s.view.kind === 'board');
  const accent = useUi((s) => s.accent);
  const phase = useBootPhase();
  const betaSession = phase.kind === 'ready' ? collaborationSession() : null;
  useEffect(() => betaSession ? trackBetaUsage(betaSession) : undefined, [betaSession]);
  const documentOpen = useWorkspace((s) => s.view.kind === 'doc');
  const sidebarOpen = useUi(s => s.sidebarOpen);
  const codeOpen = useUi(s => s.codeOpen);
  const settingsOpen = useSettings((st) => st.open);
  const [settingsSeen, setSettingsSeen] = useState(false);
  if (settingsOpen && !settingsSeen) setSettingsSeen(true);
  const shareOpen = useShare((st) => st.open);
  const [shareSeen, setShareSeen] = useState(false);
  if (shareOpen && !shareSeen) setShareSeen(true);
  const docOpen = useDoc((st) => st.open);
  const [docSeen, setDocSeen] = useState(false);
  if (docOpen && !docSeen) setDocSeen(true);
  const sdkOpen = useProjectSdk((st) => st.open);
  const [sdkSeen, setSdkSeen] = useState(false);
  if (sdkOpen && !sdkSeen) setSdkSeen(true);
  useSaveKeyGuard();
  useSidebarYield();
  useEffect(() => {
    document.documentElement.dataset.theme = themePref === 'contrast' ? 'contrast' : theme;
  }, [theme, themePref]);
  useEffect(() => {
    document.documentElement.dataset.accent = accent;
  }, [accent]);
  useEffect(() => {
    if (reduceMotion) document.documentElement.dataset.reduceMotion = '';
    else delete document.documentElement.dataset.reduceMotion;
  }, [reduceMotion]);
  useEffect(
    () =>
      diagramStore.subscribe((state, prev) => {
        if (state.errorSeq !== prev.errorSeq && state.lastError) showToast(state.lastError);
      }),
    [],
  );
  useEffect(() => startAnnouncements(), []);
  useEffect(() => seedPositions(diagramStore, requestFit, () => `${workspace.store.getState().source?.label}/${workspace.store.getState().diagram}`), []);
  // Work kept in this browser only changes from another tab of it, which has nothing to ask: what it saved comes in by itself.
  const inBrowser = useWorkspace((s) => s.source?.kind === 'indexeddb');
  const ready = phase.kind === 'ready';
  const [post, setPost] = useState(() => new URLSearchParams(location.search).get('post'));
  const [postOffer, setPostOffer] = useState<ReactNode>(null);
  const [postLate, setPostLate] = useState(false);
  // The first diagram a visitor of a post's link sees, and can touch, is the one they came for.
  const visiting = ready && post !== null && isBrowserGuest();
  const opening = changingProject || visiting;
  useEffect(() => ready ? startEditors() : undefined, [ready]);
  const postStarted = useRef(false);
  useEffect(() => {
    if (!ready || post === null || postStarted.current) return; // Strict mode runs effects twice.
    postStarted.current = true;
    // A stopped network holds nobody here: after 5 s the app shows what it has, and after 15 s it goes on without the link.
    const late = setTimeout(() => setPostLate(true), 5000);
    const done = () => { clearTimeout(late); setPostOffer(null); setPost(null); };
    // Not a lazy component: React keeps what those draw waiting for up to 0.3 s.
    void Promise.race([import('./PostLink'), new Promise<never>((_, stop) => { setTimeout(stop, 15_000); })])
      .then(({ openPost }) => openPost(post, done))
      .then((offer) => { if (offer) setPostOffer(offer); else done(); }, () => {
        showToast(uiText('Não foi possível baixar o diagrama deste link. Abra o link de novo.'));
        done();
      });
  }, [ready, post]);
  useEffect(() => ready ? keepSelection() : undefined, [ready]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || editorCovered()) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'b') {
        event.preventDefault();
        toggleSidebar();
      }
      // ⌘K / Ctrl+K from anywhere, writing included. Whoever already used the key (an editor's own command) keeps it:
      // that event arrives prevented. On a Mac, Ctrl+K in a text field is the system's "delete to the end of the line".
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'k') {
        const target = event.target as HTMLElement;
        if (!event.metaKey && /Mac/.test(navigator.platform) && (target.isContentEditable || /^(INPUT|TEXTAREA)$/.test(target.tagName))) return;
        if (uiStore.getState().presenting || target.closest?.('[role="dialog"]')) return;
        event.preventDefault();
        // A name being typed is confirmed on blur: opening the search would create the item with half of it.
        if (target.closest?.('[data-naming]')) return;
        uiStore.setState({ paletteOpen: true });
      }
      if ((event.metaKey || event.ctrlKey) && event.key === ',') {
        event.preventDefault();
        openSettings();
      }
    };
    // A link to another item of the workspace, wherever the Markdown was drawn (mouse and Enter both click it).
    // With a modifier or the middle button the browser opens a new tab, which follows the fragment on arrival.
    const onClick = (event: MouseEvent) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey) return;
      const link = (event.target as Element).closest?.('a');
      const href = link?.getAttribute('href') ?? '';
      if (!link || !ITEM_HASH.test(href)) return;
      event.preventDefault();
      void openHash(href).then(() => requestAnimationFrame(() => {
        // The link left with the page it was on: keep the reader's place on the item that opened.
        if (!link.checkVisibility({ visibilityProperty: true })) document.getElementById('canvas')?.focus();
      }));
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('click', onClick);
    return () => { window.removeEventListener('keydown', onKey); document.removeEventListener('click', onClick); };
  }, []);
  if (phase.kind !== 'ready' && !projectsOpen) return <BootScreen phase={phase} />;
  if (visiting && !postLate && !projectsOpen) return <BootScreen phase={{ kind: 'loading' }} />;
  return (
    <ReactFlowProvider>
      {projectsOpen && <ChunkBoundary fill><Suspense fallback={<BootScreen phase={{ kind: 'loading' }} />}><ProjectsView /></Suspense></ChunkBoundary>}
      <div inert={projectsOpen || opening || undefined} className={`${projectsOpen ? 'hidden' : 'flex'} h-full w-full min-w-0 flex-col overflow-hidden`}>
        <SkipLink />
        <LiveRegion />
        <NewVersionNotice />
        {postOffer && <ChunkBoundary quiet onError={() => setPost(null)}>{postOffer}</ChunkBoundary>}
        {betaSession?.mode === 'cloud' && betaSession.owner && !presenting && <ChunkBoundary><Suspense fallback={null}><DraftOffer session={betaSession} examples={pristineExamples} /></Suspense></ChunkBoundary>}
        {collaborationSession() && <ChunkBoundary><Suspense fallback={null}><CollaborationBridge /></Suspense></ChunkBoundary>}
        <div className="sk-workspace-surface relative flex min-h-0 min-w-0 flex-1" data-surface={documentOpen ? 'document' : 'canvas'} data-sidebar-open={sidebarOpen} data-code-open={codeOpen}>
          {/* The bar (absolute, above everything) comes first in the DOM so Tab meets it before the sidebar and the canvas. */}
          {!presenting && !overview && <TopBar />}
          {!presenting && <SidebarDock />}
          <MainView />
          {!presenting && <RightDock />}
          {!presenting && <ChatDock />}
          {!presenting && <RepositoryDock />}
          {!presenting && !inBrowser && <ChunkBoundary quiet><Suspense fallback={null}><ExternalChangesBanner /></Suspense></ChunkBoundary>}
          {!presenting && <CloudRepositoryWatch />}
          {!presenting && <RepositorySyncGate />}
        </div>
        {docSeen && <ChunkBoundary overlay onError={docSession.close}><Suspense fallback={null}><DocModal /></Suspense></ChunkBoundary>}
        {sdkSeen && <ChunkBoundary overlay onError={closeProjectSdk}><Suspense fallback={null}><ProjectSdkModal /></Suspense></ChunkBoundary>}
        <ContextModalMount />
        <PaletteHost />
        {templatesOpen && <ChunkBoundary overlay onError={closeTemplateGallery}><Suspense fallback={null}><TemplateGallery /></Suspense></ChunkBoundary>}
        {libraryEditorOpen && <ChunkBoundary overlay><Suspense fallback={null}><WorkspaceLibraryEditor /></Suspense></ChunkBoundary>}
        {shareSeen && <ChunkBoundary overlay onError={closeShare}><Suspense fallback={null}><ShareDialog /></Suspense></ChunkBoundary>}
        {settingsSeen && <ChunkBoundary overlay onError={closeSettings}><Suspense fallback={null}><SettingsModal /></Suspense></ChunkBoundary>}
      </div>
      {creating && !projectsOpen && <ChunkBoundary overlay><Suspense fallback={null}><CreateWorkspaceDialog /></Suspense></ChunkBoundary>}
      {opening && <div role="status" aria-live="polite" className="fixed inset-0 z-[70] flex items-center justify-center bg-(--sk-overlay) text-body text-ink">{uiText("Abrindo workspace…")}</div>}
    </ReactFlowProvider>
  );
}
