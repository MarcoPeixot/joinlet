import type { Viewport } from '@xyflow/react';
import type { StorageAdapter } from '@strukt/workspace';
import { ReactFlowProvider } from '@xyflow/react';
import { Suspense, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { CanvasScopeProvider } from '../canvas/scope';
import { DiagramCanvas } from '../canvas/DiagramCanvas';
import { CanvasChrome } from '../app/CanvasChrome';
import { useAi } from '../ai/session';
import { lazyWithRetry } from '../ui/lazyWithRetry';
import { CommentsMount } from '../comments/lazy';
import { diagramStore } from '../state/appStore';
import { createDiagramStore } from '../state/diagramStore';
import { workspace, useWorkspace } from '../workspace/appWorkspace';
import { useUi } from '../ui/uiStore';
import { ChunkBoundary } from '../ui/ChunkBoundary';
import { uiText } from '../i18n';
import { keepEditor } from './session';

/** The AI composer stays out of the first download until someone opens it. */
const AiComposer = lazyWithRetry(() => import('../panels/AiPanel').then((m) => ({ default: m.AiComposer })));
const cameras = new WeakMap<StorageAdapter, Map<string, Viewport>>();

/** Each group keeps its camera. Only the focused diagram owns global tools and the collaboration room. */
export function DiagramEditor({ slug, active, group }: { slug: string; active: boolean; group: string }) {
  const storage = workspace.storage();
  const saved = storage ? cameras.get(storage) ?? new Map<string, Viewport>() : new Map<string, Viewport>();
  if (storage) cameras.set(storage, saved);
  const cameraKey = `${group}:${slug}`;
  const snapshot = useWorkspace(s => s.data?.diagrams[slug]);
  const local = useMemo(() => createDiagramStore(), [slug]);
  const presenting = useUi(s => s.presenting);
  const aiOpen = useAi(s => s.open);
  const [aiSeen, setAiSeen] = useState(false);
  if (aiOpen && !aiSeen) setAiSeen(true);
  useLayoutEffect(() => {
    if (active || !snapshot) return;
    local.getState().setReadOnly(null);
    local.getState().load(snapshot);
    local.getState().setReadOnly(uiText('Ative este grupo para editar o diagrama.'));
  }, [snapshot, active, local]);
  // A local edit (the model or the positions moved and undo grew) keeps this preview tab, as in VS Code.
  useEffect(() => active ? diagramStore.subscribe((state, prev) => {
    if (state.past.length > prev.past.length && (state.model !== prev.model || state.layout.nodes !== prev.layout.nodes)) keepEditor({ kind: 'diagram', slug });
  }) : undefined, [active, slug]);
  const scope = useMemo(() => ({ kind: 'diagram' as const, store: active ? diagramStore : local }), [active, local]);
  return <ReactFlowProvider><CanvasScopeProvider value={scope}>
    <div className="sk-workbench-canvas relative h-full w-full overflow-hidden" data-view="diagram" data-presenting={presenting || undefined} data-active-canvas={active || undefined}>
      <ChunkBoundary fill><DiagramCanvas inactive={!active} initialViewport={saved.get(cameraKey)} onViewportChange={viewport => saved.set(cameraKey, viewport)} /></ChunkBoundary>
      {active && <><ChunkBoundary><CanvasChrome /></ChunkBoundary>{!presenting && aiSeen && <ChunkBoundary><Suspense fallback={null}><AiComposer /></Suspense></ChunkBoundary>}<CommentsMount /></>}
    </div>
  </CanvasScopeProvider></ReactFlowProvider>;
}
