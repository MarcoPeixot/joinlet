import { matchesCollaborationSession } from '../workspace/collaborativeSource';
import { useCitationResolver } from '../workspace/useCitationResolver';
import { DiagramReferences } from '../workspace/DiagramReferences';
import { editorLanguage } from '../i18n/codemirror';
import { getLocale, uiText } from '../i18n';
import { createPortal } from 'react-dom';
import { documentCommands } from './commands';
import { textChanges } from './textChanges';
import { selectionToolbar } from './selection';
import type { SelectionAnchor } from './selection';
import './documents.css';
import { defaultKeymap, history, historyKeymap, isolateHistory } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { Compartment, EditorState, Transaction } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { own } from '@strukt/core';
import { docLink, referencesTo } from '@strukt/workspace';
import { AlignLeft, Bold, ChevronDown, ChevronRight, Code, Eye, FileText, Heading1, Heading2, Heading3, Italic, Link, Link2, List, Pencil, Quote, SlidersHorizontal } from 'lucide-react';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { diagramStore, useDiagram } from '../state/appStore';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Menu, MenuItem, MenuLabel } from '../ui/Menu';
import { editorTheme } from '../ui/editorTheme';
import { showToast, uiStore, useUi } from '../ui/uiStore';
import { findPassage } from './find';
import { lfText, stripCarriageReturns } from '@strukt/workspace/collaboration';
import { remoteChanges } from './remoteChanges';
import type { YTextEvent } from 'yjs';
import { applyFormat } from './format';
import { livePreviewWithReferences, markdownHighlight } from './livePreview';
import { commentMarks } from './commentMarks';
import { docCommentBridge } from './commentBridge';
import { remoteCursors, resolveCursors, selectionPresence, setRemoteCursors } from './remoteCursors';
import type { FormatKind } from './format';
import { revealElement } from '../workspace/actions';
import { useWorkspace, workspace } from '../workspace/appWorkspace';
import { collaborationSession, isReaderOnly, isViewOnly } from '../workspace/boot';
import { takeTyping } from '../app/createFocus';
import type { CollaborationClient, CollaborationStatus } from '../workspace/collaboration';
import { MAX_FILE_BYTES, closeCollaborationClient, collaborationClient, NO_ROOM } from '../workspace/collaboration';
import { showCollaborationClient, useCollaborationEpoch } from '../workspace/collaborationView';
import { useMarkdownReady } from './markdown';
import { useStore } from 'zustand';
import { unsentStore } from '../workspace/unsent';
import { readPlace, writePlace } from '../workspace/place';
import { ChunkBoundary } from '../ui/ChunkBoundary';
import { lazyWithRetry } from '../ui/lazyWithRetry';

/** The comment buttons of the doc's toolbar live with the comments (their chunk loads beside the editor). */
const DocCommentButtons = lazyWithRetry(() => import('../comments/DocCommentButtons'));
/** The visual form of the document (blocks, optionally laid out by the AI); loads only when someone opens it. */
const RichDocView = lazyWithRetry(() => import('./rich/RichDocView'));

/** Empty "Referenciado por": an action that sets `link: "doc:<slug>"` on a node of the open diagram. */
function LinkToNode({ slug }: { slug: string }) {
  const model = useDiagram((s) => s.model);
  const nodes = model.order.filter((id) => model.elements[id]?.kind === 'node').slice(0, 40);
  if (isViewOnly()) return <span className="text-faint">{uiText("Sem vínculos")}</span>;
  if (!nodes.length) return <span className="text-faint">{uiText("Nenhum nó no diagrama aberto para vincular.")}</span>;
  return (
    <Menu
      label={uiText("Vincular a um nó")}
      align="start"
      trigger={<Button size="sm" variant="secondary" icon={<Link2 size={12} />}>{uiText("Vincular a um nó")}</Button>}
    >
      <MenuLabel>{uiText("Nó do diagrama aberto")}</MenuLabel>
      {nodes.map((id) => (
        <MenuItem
          key={id}
          onSelect={() => {
            if (diagramStore.getState().apply([{ op: 'update', id, set: { link: docLink(slug) } }])) showToast(uiText("“{0}” agora aponta para este documento.", [model.elements[id]?.label ?? id]));
          }}
        >
          {model.elements[id]?.label ?? id}
        </MenuItem>
      ))}
    </Menu>
  );
}

/** At most this many references show as chips; the rest live in a "+N" menu so the band stays one line. */
const CHIPS = 3;

function ReferencedBy({ slug }: { slug: string }) {
  const diagrams = useWorkspace((s) => s.data?.diagrams);
  const order = useWorkspace((s) => s.data?.manifest.diagrams);
  const refs = useMemo(() => (diagrams && order ? referencesTo(slug, diagrams, order) : []), [slug, diagrams, order]);
  const more = refs.slice(CHIPS);
  return (
    <section aria-label={uiText("Referenciado por")} className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-caption">
      {refs.length > 0 && <span className="mr-1 shrink-0 text-caption font-medium text-muted">{uiText("Referenciado por")}</span>}
      {refs.length === 0 && <LinkToNode slug={slug} />}
      {refs.slice(0, CHIPS).map((ref) => (
        <button
          key={`${ref.diagram}/${ref.id}`}
          type="button"
          className="inline-flex min-w-0 max-w-[220px] items-center gap-1.5 rounded-full border border-line bg-panel-2 px-2.5 py-0.5 transition-colors duration-(--sk-motion-fast) hover:border-accent/40 hover:bg-accent-soft hover:text-accent"
          onClick={() => void revealElement(ref.diagram, ref.id)}
        >
          <Link2 size={12} className="shrink-0" />
          <span className="truncate">{ref.label} <span className="text-muted">{"·"} {ref.diagramTitle}</span></span>
        </button>
      ))}
      {more.length > 0 && (
        <Menu
          label={uiText("Outras referências")}
          align="start"
          trigger={<button type="button" className="shrink-0 rounded-full border border-line px-2.5 py-0.5 text-muted hover:bg-panel-2 hover:text-ink" aria-label={uiText("Mais {0} referências", [more.length])}>{"+"}{more.length}</button>}
        >
          {more.map((ref) => (
            <MenuItem key={`${ref.diagram}/${ref.id}`} onSelect={() => void revealElement(ref.diagram, ref.id)}>
              {ref.label} {"·"} {ref.diagramTitle}
            </MenuItem>
          ))}
        </Menu>
      )}
    </section>
  );
}

const FORMATS: { kind: FormatKind; label: string; icon: ReactNode }[] = [
  { kind: 'bold', label: uiText("Negrito"), icon: <Bold size={14} /> },
  { kind: 'italic', label: uiText("Itálico"), icon: <Italic size={14} /> },
  { kind: 'list', label: uiText("Lista"), icon: <List size={14} /> },
  { kind: 'link', label: "Link", icon: <Link size={14} /> },
  { kind: 'code', label: uiText("Código"), icon: <Code size={14} /> },
  { kind: 'quote', label: uiText("Citação"), icon: <Quote size={14} /> },
];

function FormatBar({ disabled, onFormat, label = uiText("Formatação") }: { disabled: boolean; onFormat: (kind: FormatKind) => void; label?: string }) {
  return (
    <div role="toolbar" aria-label={label} className="min-w-0">
      <Menu label={uiText("Estilo do texto")} align="start" trigger={<button type="button" disabled={disabled} className="flex h-7 shrink-0 items-center gap-2 rounded-control px-2 text-caption text-muted hover:bg-panel-2" onMouseDown={(event) => event.preventDefault()}>{uiText("Texto")} <ChevronDown size={12} /></button>}>
        {([{ kind: 'paragraph', label: uiText("Texto"), icon: <AlignLeft size={15} /> }, { kind: 'heading1', label: uiText("Título 1"), icon: <Heading1 size={15} /> }, { kind: 'heading2', label: uiText("Título 2"), icon: <Heading2 size={15} /> }, { kind: 'heading3', label: uiText("Título 3"), icon: <Heading3 size={15} /> }] as const).map(({ kind, label, icon }) => <MenuItem key={kind} icon={icon} onSelect={() => onFormat(kind)}>{label}</MenuItem>)}
      </Menu>
      <span className="sk-doc-tool-divider" />
      {FORMATS.map(({ kind, label, icon }) => (
        <IconButton key={kind} label={label} disabled={disabled} className="h-7 min-w-7 px-1.5" onMouseDown={(event) => event.preventDefault()} onClick={() => onFormat(kind)}>
          {icon}
        </IconButton>
      ))}
    </div>
  );
}

/** One live document editor with its own history, selection, scroll and collaboration room. */
export function DocView({ slug, active = true, heading, actions, activate, onEdit }: { slug: string; active?: boolean; heading?: ReactNode; actions?: ReactNode; activate?: () => Promise<void>; onEdit?: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [formatOpen, setFormatOpen] = useState(false);
  // People who can only read open the visual form; people who edit or comment open the editor (comments are made on selected text).
  const [mode, setMode] = useState<'edit' | 'visual'>(() => (isReaderOnly() ? 'visual' : 'edit'));
  const [referencesOpen, setReferencesOpen] = useState(false);
  const [selectionAnchor, setSelectionAnchor] = useState<SelectionAnchor | null>(null);
  const selectionRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const source = useWorkspace((s) => s.source);
  const sharedRef = useRef<CollaborationClient | null>(null);
  const [status, setStatus] = useState<CollaborationStatus | null>(null);
  const epoch = useCollaborationEpoch();
  const isShared = matchesCollaborationSession(source?.label, collaborationSession());
  const [ready, setReady] = useState(false);
  /** The live connection is taking too long: the saved text is on screen, read-only, until the room arrives. */
  const [saved, setSaved] = useState(false);
  const unwritten = useStore(unsentStore, (s) => s.sync === 'unwritten');
  const live = useRef(new Compartment()).current;
  // `own()`, not `docs[slug]`: a doc named "constructor" (a valid slug, only `__proto__` is refused)
  // would otherwise resolve to Object.prototype.constructor instead of reading as missing.
  const text = useWorkspace((s) => (s.data ? own(s.data.docs, slug) : undefined) ?? '');
  const mdReady = useMarkdownReady();
  const resolveCitations = useCitationResolver();
  const title = useWorkspace((s) => s.data?.manifest.docs.find((item) => item.slug === slug)?.title ?? slug);
  const wordCount = useMemo(() => text.match(/[\p{L}\p{N}_]+(?:['’−-][\p{L}\p{N}_]+)*/gu)?.length ?? 0, [text]);
  const readingMinutes = Math.max(1, Math.ceil(wordCount / 220));
  const readOnly = isViewOnly();
  const offline = isShared && ready && status !== 'connected';
  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Element;
      if (!host.current?.contains(target) && !selectionRef.current?.contains(target) && !target.closest('[role="menu"]')) setSelectionAnchor(null);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setSelectionAnchor(null); };
    window.addEventListener('pointerdown', dismiss, true); window.addEventListener('keydown', escape);
    return () => { window.removeEventListener('pointerdown', dismiss, true); window.removeEventListener('keydown', escape); };
  }, []);

  useEffect(() => {
    const session = collaborationSession();
    const shared = session && matchesCollaborationSession(source?.label, session) ? collaborationClient(session, `doc:${slug}`) : null;
    sharedRef.current = shared;
    setReady(false);
    setSaved(false);
    /** Where this person last was, as announced to the others. */
    let cursor: Parameters<CollaborationClient['setPresence']>[0] = null;
    let preview: EditorView | null = null;
    const place = `doc:${session?.repo ?? source?.label}:${slug}`;
    let previewTimer: ReturnType<typeof setTimeout> | undefined;
    setStatus(shared?.shownStatus ?? null);
    let unregister = () => {};
    const data = workspace.store.getState().data;
    const ytext = shared?.doc.getText('content');
    const editable = new Compartment();
    let view: EditorView | null = null;
    let applying = false;
    const updateYText = (next: string, origin?: unknown) => {
      if (!shared || !ytext) return;
      const old = ytext.toString();
      if (old === next) return;
      shared.doc.transact(() => {
        for (const change of textChanges(old, next).reverse()) {
          ytext.delete(change.from, change.to - change.from);
          if (change.insert) ytext.insert(change.from, change.insert);
        }
      }, origin);
    };
    const start = () => {
      if (view || (shared && !shared.ready)) return;
      if (shared) {
        stripCarriageReturns(ytext!);
        unregister = workspace.registerCollaborativeDoc(slug);
        workspace.applyCollaborativeDoc(slug, ytext!.toString());
      }
      clearTimeout(previewTimer);
      preview?.destroy();
      preview = null;
      setSaved(false);
      const initialText = lfText(shared ? ytext!.toString() : (data ? own(data.docs, slug) : undefined) ?? '');
      view = new EditorView({
        parent: host.current!,
        state: EditorState.create({
          doc: initialText,
          selection: { anchor: initialText.length },
          extensions: [
          editorLanguage,
            history(),
            keymap.of([{ key: 'Mod-b', run: () => { format('bold'); return true; } }, { key: 'Mod-i', run: () => { format('italic'); return true; } }, ...defaultKeymap, ...historyKeymap]),
            markdown({ base: markdownLanguage }),
            documentCommands,
            selectionToolbar(setSelectionAnchor),
            markdownHighlight,
            live.of([]),
            EditorView.lineWrapping,
            EditorView.contentAttributes.of({ 'aria-label': uiText("Conteúdo do documento") }),
            placeholder(uiText("Escreva algo ou digite / para inserir…")),
            editorTheme,
            // A read-only link keeps the editor focusable (the state is read-only): a passage can still be selected to comment on it.
            editable.of(EditorView.editable.of(!shared?.fatal)),
            EditorState.readOnly.of(isViewOnly()),
            // Said before it happens: a Cloud file holds 1 MB, and text past it would never be written.
            EditorState.transactionFilter.of((tr) => {
              if (shared?.session.mode !== 'cloud' || !tr.docChanged || tr.annotation(Transaction.addToHistory) === false) return tr;
              if (tr.newDoc.length <= tr.startState.doc.length || tr.newDoc.length <= MAX_FILE_BYTES / 3 || new TextEncoder().encode(tr.newDoc.toString()).length <= MAX_FILE_BYTES) return tr;
              showToast(uiText("Este documento chegou ao limite de 1 MB. Divida o conteúdo em outro documento."));
              return [];
            }),
            ...(shared ? remoteCursors : []),
            ...commentMarks,
            EditorView.updateListener.of((update) => {
              if (update.docChanged && !applying) {
                onEdit?.();
                // The file keeps its line endings: the merge with an outside write compares them line by line.
                if (!shared) return workspace.setDoc(slug, update.state.doc.sliceString(0, undefined, own(workspace.store.getState().data?.docs ?? {}, slug)?.includes('\r\n') ? '\r\n' : '\n'));
                const changes: { from: number; to: number; insert: string }[] = [];
                update.changes.iterChanges((from, to, _fromB, _toB, insert) => changes.push({ from, to, insert: insert.toString() }));
                shared.doc.transact(() => {
                  for (const change of changes.reverse()) {
                    ytext!.delete(change.from, change.to - change.from);
                    if (change.insert) ytext!.insert(change.from, change.insert);
                  }
                }, view);
                workspace.applyCollaborativeDoc(slug, ytext!.toString());
              }
              // Where this person's cursor is, for the others (only after the text itself reached the shared doc).
              if (shared && !applying && (update.docChanged || update.selectionSet) && update.view.hasFocus) {
                const { anchor, head } = update.state.selection.main;
                cursor = { doc: selectionPresence(ytext!, anchor, head) };
                shared.setPresence(cursor);
              }
            }),
          ],
        }),
      });
      viewRef.current = view;
      // The same line at the top as before the reload; positions survive what scroll heights (estimates) do not.
      const created = view;
      const at = readPlace<{ pos: number; offset: number }>(place);
      if (at && at.pos <= created.state.doc.length) created.dispatch({ effects: EditorView.scrollIntoView(at.pos, { y: 'start', yMargin: -at.offset }) });
      created.scrollDOM.addEventListener('scroll', () => {
        if (!created.scrollDOM.clientHeight) return;
        const top = created.scrollDOM.scrollTop - created.documentPadding.top;
        const line = created.lineBlockAtHeight(Math.max(0, top));
        writePlace(place, { pos: line.from, offset: Math.round(top - line.top) });
      }, { passive: true });
      setReady(true);
      // A frame later, so that a view thrown away right after mounting (strict mode) takes nothing.
      requestAnimationFrame(() => {
        if (viewRef.current !== created || created.state.readOnly) return;
        takeTyping(slug, (typed, focus) => {
          const at = created.state.doc.length;
          if (typed) created.dispatch({ changes: { from: at, insert: typed }, selection: { anchor: at + typed.length }, scrollIntoView: true });
          if (focus) created.focus();
        });
      });
    };
    const onYText = (event: YTextEvent, transaction: { origin: unknown }) => {
      if (!view || transaction.origin === view) return;
      const old = view.state.doc.toString();
      const next = ytext!.toString();
      // A tab running an older app can still send one: taking it out calls this again, with the text the editor can show.
      if (next.includes('\r')) return stripCarriageReturns(ytext!);
      const changes = view.state.changes(remoteChanges(old, next, event.delta));
      applying = true;
      // The snapshot keeps the same lines on screen when text arrives above them.
      try { view.dispatch({ changes, effects: view.scrollSnapshot().map(changes), annotations: Transaction.addToHistory.of(false) }); }
      finally { applying = false; }
      workspace.applyCollaborativeDoc(slug, next);
    };
    ytext?.observe(onYText);
    // The others' cursors: redrawn on every presence or text change (relative positions are resolved against the live text).
    let refreshQueued = false;
    const refreshCursors = () => {
      if (refreshQueued) return;
      refreshQueued = true;
      queueMicrotask(() => {
        refreshQueued = false;
        if (view && shared && ytext) view.dispatch({ effects: setRemoteCursors.of(resolveCursors(shared.others, ytext)) });
      });
    };
    ytext?.observe(refreshCursors);
    // A doc in a hidden editor tab stays mounted: its cursor leaves with it and comes back with it.
    const shown = shared ? new IntersectionObserver(([entry]) => shared.setPresence(entry!.isIntersecting ? cursor : null)) : null;
    shown?.observe(host.current!);
    const stopCursors = shared ? shared.subscribe(refreshCursors) : () => {};
    const stopReady = shared ? shared.subscribe(() => {
      setStatus(shared.shownStatus);
      start();
      // Stays editable while the connection is down (the client keeps the edits); locking it would drop the focus
      // and swallow what is being typed.
      view?.dispatch({ effects: editable.reconfigure(EditorView.editable.of(!shared.fatal)) });
    }) : () => {};
    const stopWorkspace = workspace.store.subscribe((state, previous) => {
      const next = state.data ? own(state.data.docs, slug)?.replace(/\r\n?/g, '\n') : undefined;
      const old = previous.data ? own(previous.data.docs, slug)?.replace(/\r\n?/g, '\n') : undefined;
      if (next === undefined || next === old) return;
      // A workspace just read from storage (import, reload) is not this tab's edit: the host merges the written file
      // into the room, and pushing it from here as well would insert the text twice.
      if (shared) { if (state.source === previous.source && next !== ytext?.toString()) updateYText(next); }
      else if (view && next !== view.state.doc.toString()) {
        applying = true;
        // Only what differs: the cursor stays where the person is typing, and undo does not take back another writer's text.
        try { view.dispatch({ changes: textChanges(view.state.doc.toString(), next), annotations: Transaction.addToHistory.of(false) }); }
        finally { applying = false; }
      }
    });
    start();
    if (shared && !view) {
      previewTimer = setTimeout(() => {
        preview = new EditorView({
          parent: host.current!,
          state: EditorState.create({
            doc: (data ? own(data.docs, slug) : undefined) ?? '',
            extensions: [markdown({ base: markdownLanguage }), markdownHighlight, EditorView.lineWrapping, editorTheme, EditorState.readOnly.of(true), EditorView.editable.of(false),
              EditorView.contentAttributes.of({ 'aria-label': uiText("Conteúdo do documento") })],
          }),
        });
        setSaved(true);
      }, 2000);
    }
    if (viewRef.current) {
      viewRef.current.scrollDOM.tabIndex = 0;
      viewRef.current.scrollDOM.setAttribute('aria-label', uiText('Rolagem do documento'));
    }
    return () => {
      clearTimeout(previewTimer);
      preview?.destroy();
      stopCursors();
      shown?.disconnect();
      ytext?.unobserve(refreshCursors);
      shared?.setPresence(null);
      stopWorkspace();
      stopReady();
      unregister();
      ytext?.unobserve(onYText);
      if (docCommentBridge.view === view) docCommentBridge.setView(null);
      view?.destroy();
      viewRef.current = null;
      sharedRef.current = null;
      // Deleted here: leave its room (the host sees the file gone and tells the other peers).
      if (shared && session && own(workspace.store.getState().data?.docs ?? {}, slug) === undefined) closeCollaborationClient(session, `doc:${slug}`);
    };
  }, [slug, source, epoch]);

  // Both editors remain mounted. Only the focused pane owns comments, presence and the chat target.
  // Published before the room arrives too: a connection that never comes has to show and offer a retry.
  useEffect(() => {
    if (!active || !sharedRef.current) return;
    return showCollaborationClient(sharedRef.current);
  }, [active, slug, source, epoch]);
  useEffect(() => {
    if (!active || !ready || !viewRef.current) { setSelectionAnchor(null); return; }
    const view = viewRef.current;
    docCommentBridge.setView(view, slug);
    return () => { if (docCommentBridge.view === view) docCommentBridge.setView(null); };
  }, [active, ready, slug, epoch]);
  useEffect(() => {
    viewRef.current?.dispatch({ effects: live.reconfigure(mdReady ? livePreviewWithReferences(resolveCitations) : []) });
  }, [ready, live, mdReady, resolveCitations]);

  // The search led here: show the passage (in the text, whatever form was open) and select it.
  const passage = useUi((s) => s.passage);
  useEffect(() => {
    const view = viewRef.current;
    if (!active || !ready || !view || passage?.slug !== slug) return;
    setMode('edit');
    // After the palette has given focus back and the editor is visible again.
    const timer = setTimeout(() => {
      const hit = findPassage(view.state.doc.toString(), passage.query);
      if (hit) view.dispatch({ selection: { anchor: hit.from, head: hit.to }, effects: EditorView.scrollIntoView(hit.from, { y: 'center' }) });
      view.focus();
      uiStore.setState({ passage: null });
    }, 250);
    return () => clearTimeout(timer);
  }, [active, ready, slug, passage]);

  const insertOutline = (template: 'outline' | 'adr' = 'outline') => {
    const view = viewRef.current;
    if (!view || view.state.readOnly || !view.state.facet(EditorView.editable)) return;
    const outline = template === 'adr' ? uiText("# {0}\n\n## Contexto\n\nDescreva o problema e suas restrições.\n\n## Decisão\n\nRegistre a decisão e sua motivação.\n\n## Consequências\n\nListe os benefícios e os compromissos assumidos.\n", [title]) : uiText("# {0}\n\n## Visão geral\n\nDescreva o objetivo desta arquitetura.\n\n## Componentes\n\n- Componente e sua responsabilidade\n\n## Fluxo de dados\n\nDescreva como os dados percorrem o sistema.\n", [title]);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: outline }, selection: { anchor: outline.indexOf(uiText("Descreva")), head: outline.indexOf(uiText("Descreva")) } , annotations: isolateHistory.of('full') });
    view.focus();
  };

  const format = (kind: FormatKind) => {
    const view = viewRef.current;
    if (!view || view.state.readOnly || !view.state.facet(EditorView.editable)) return;
    const { from, to } = view.state.selection.main;
    const result = applyFormat(view.state.doc.toString(), from, to, kind);
    view.dispatch({ changes: result.change, selection: { anchor: result.selStart, head: result.selEnd }, annotations: isolateHistory.of('full') });
    view.focus();
    requestAnimationFrame(() => { if (viewRef.current === view) view.focus(); });
  };

  const blank = text.trim() === '';
  const starter = blank || text.trim() === `# ${title}`;
  const starters = <div className="sk-doc-starters">
    <p>{uiText("Começar com um modelo")}</p>
    <div>
      <button type="button" onClick={() => insertOutline()}><FileText size={15} /><span>{uiText("Visão da arquitetura")}</span></button>
      <button type="button" onClick={() => insertOutline('adr')}><AlignLeft size={15} /><span>{uiText("Registro de decisão")}</span></button>
    </div>
  </div>;
  return (
    <div className="sk-document" data-active={active} data-empty={blank}>
      <div className="sk-doc-header">
        <div className="sk-doc-heading">
          {heading ?? <div className="sk-doc-breadcrumb"><span>{uiText("Documentos")}</span><ChevronRight size={14} className="shrink-0" aria-hidden /><FileText size={14} className="sk-doc-breadcrumb-icon shrink-0" /><strong>{title}</strong></div>}
          <div className="sk-doc-header-actions">
            {actions}
            <span className="sk-doc-tool-divider" />
            <div className="sk-doc-mode" role="group" aria-label={uiText("Modo do documento")}>
              <button type="button" aria-pressed={mode === 'edit'} onClick={() => setMode('edit')}><Pencil size={12} />{readOnly ? uiText("Texto") : uiText("Editar")}</button>
              <button type="button" aria-pressed={mode === 'visual'} onClick={() => setMode('visual')}><Eye size={12} />{uiText("Visual")}</button>
            </div>
            {!readOnly && mode === 'edit' && <IconButton label={uiText("Mostrar formatação")} pressed={formatOpen} onClick={() => setFormatOpen((value) => !value)}><SlidersHorizontal /></IconButton>}
            <IconButton label={uiText("Vínculos do documento")} pressed={referencesOpen} onClick={() => setReferencesOpen((value) => !value)}><Link2 /></IconButton>
            <ChunkBoundary quiet><Suspense fallback={null}><DocCommentButtons slug={slug} disabled={!ready || mode === 'visual'} activate={activate} /></Suspense></ChunkBoundary>
          </div>
        </div>
        {referencesOpen && <div className="sk-doc-links"><ReferencedBy slug={slug} /></div>}
      </div>
      {formatOpen && mode === 'edit' && <div className="sk-doc-tools"><FormatBar disabled={!ready || readOnly} onFormat={format} /></div>}
      {active && selectionAnchor && !formatOpen && mode === 'edit' && createPortal(<div ref={selectionRef} className="sk-doc-selection-toolbar sk-pop" style={{ left: selectionAnchor.left, top: selectionAnchor.top, width: selectionAnchor.width }} onMouseDown={(event) => event.preventDefault()}><FormatBar label={uiText("Formatação da seleção")} disabled={!ready || readOnly} onFormat={format} /></div>, document.body)}
      {mode === 'edit' && <DiagramReferences markdown={text} resolve={resolveCitations} />}
      <div className="sk-doc-body">
        {mode === 'visual' && <ChunkBoundary><Suspense fallback={null}><RichDocView title={title} markdown={text} readOnly={readOnly} /></Suspense></ChunkBoundary>}
        {/* Stays mounted while the visual form is open: its history, selection and collaboration room live in it. */}
        <div className="sk-doc-editor" hidden={mode === 'visual'}>
          <div ref={host} role="group" aria-label={uiText("Editor do documento")} className="sk-doc-editor-host" />
          {isShared && !ready && !saved && <div className="absolute inset-0 flex items-center justify-center bg-panel/90 text-muted">{status === 'busy' ? NO_ROOM : status === 'error' ? uiText("Falha na colaboração. Verifique a conexão.") : uiText("Sincronizando documento…")}</div>}
          {starter && !saved && <>{blank && <div className="sk-doc-blank-title">{title}</div>}{!readOnly && starters}</>}
        </div>

      </div>
      {isShared && collaborationSession()?.mode === 'cloud' && text.length > MAX_FILE_BYTES * 0.9 && <p className="px-4 py-1 text-caption text-danger">{uiText("Este documento está perto do limite de 1 MB, o maior que o Joinlet Cloud grava.")}</p>}
      <div className="sk-doc-footer"><span role={offline || saved ? 'status' : undefined} className={offline || saved ? 'text-danger' : undefined}>{saved ? uiText("Somente leitura") : !offline ? (readOnly ? uiText("Somente leitura") : uiText("Edição ao vivo")) : status === 'busy' ? NO_ROOM : unwritten ? uiText("Ainda não gravado no arquivo.") : status === 'error' ? uiText("Falha na colaboração. Verifique a conexão.") : readOnly ? uiText("Sem conexão.") : uiText("Sem conexão: o texto fica neste navegador até ser enviado.")}</span><span>{wordCount.toLocaleString(getLocale())} {wordCount === 1 ? uiText("palavra") : uiText("palavras")}{wordCount > 0 && uiText(" · {0} min de leitura", [readingMinutes])}</span></div>
    </div>
  );
}
