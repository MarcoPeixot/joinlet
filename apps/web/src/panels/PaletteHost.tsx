import { useReactFlow } from '@xyflow/react';
import { useCallback, useMemo } from 'react';
import { buildCommands } from '../actions/commands';
import type { Command } from '../actions/commands';
import { searchDocs } from '../docs/find';
import { uiText } from '../i18n';
import { uiStore, useUi } from '../ui/uiStore';
import { openItem } from '../workspace/actions';
import { useWorkspace, workspace } from '../workspace/appWorkspace';
import { CommandPalette } from './CommandPalette';

/** Away from a diagram, only what does not act on one (the diagram left open behind must not be edited). */
const ANYWHERE = /^(goto-|open-|export-zip$|settings|reload-disk$|theme$|github$)/;

/** The palette of the whole app: it opens over a diagram, a document, a sketch or the Overview. */
export default function PaletteHost() {
  const flow = useReactFlow();
  const center = useCallback(() => {
    const pane = document.querySelector('[data-active-canvas] .react-flow')?.getBoundingClientRect();
    return flow.screenToFlowPosition({ x: pane ? pane.left + pane.width / 2 : window.innerWidth / 2, y: pane ? pane.top + pane.height / 2 : window.innerHeight / 2 });
  }, [flow]);
  const flowAnimation = useUi((s) => s.flowAnimation);
  const onDiagram = useWorkspace((s) => s.view.kind === 'diagram');
  const manifest = useWorkspace((s) => s.data?.manifest);
  const commands = useMemo(() => {
    const all = buildCommands({ center, flowAnimation, items: manifest && { diagram: manifest.diagrams, doc: manifest.docs, sketch: manifest.sketches } });
    return onDiagram ? all : all.filter((command) => ANYWHERE.test(command.id));
  }, [center, flowAnimation, manifest, onDiagram]);
  const passages = useCallback((query: string): Command[] => {
    const data = workspace.store.getState().data;
    if (!data) return [];
    return searchDocs(data.manifest.docs, (slug) => (Object.hasOwn(data.docs, slug) ? data.docs[slug] : undefined), query).map((hit) => ({
      id: `passage-${hit.slug}`,
      title: hit.title,
      detail: hit.snippet,
      section: uiText("Nos documentos"),
      run: () => void openItem('doc', hit.slug).then(() => uiStore.setState({ passage: { slug: hit.slug, query } })),
    }));
  }, []);
  return <CommandPalette commands={commands} passages={passages} />;
}
