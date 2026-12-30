import { useCallback, useEffect, useMemo } from 'react';
import { activeCanvas } from '../app/CanvasChrome';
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
  const flowAnimation = useUi((s) => s.flowAnimation);
  const onDiagram = useWorkspace((s) => s.view.kind === 'diagram');
  const manifest = useWorkspace((s) => s.data?.manifest);
  const view = useWorkspace((s) => s.view);
  useEffect(() => {
    const passage = uiStore.getState().passage;
    if (passage && !(view.kind === 'doc' && view.slug === passage.slug)) uiStore.setState({ passage: null });
  }, [view]);
  const commands = useMemo(() => {
    const all = buildCommands({ center: () => activeCanvas.center(), flowAnimation, items: manifest && { diagram: manifest.diagrams, doc: manifest.docs, sketch: manifest.sketches } });
    return onDiagram ? all : all.filter((command) => ANYWHERE.test(command.id));
  }, [flowAnimation, manifest, onDiagram]);
  const passages = useCallback((query: string): Command[] => {
    const data = workspace.store.getState().data;
    if (!data) return [];
    return searchDocs(data.manifest.docs, (slug) => (Object.hasOwn(data.docs, slug) ? data.docs[slug] : undefined), query).map((hit) => ({
      id: `passage-${hit.slug}`,
      title: hit.title,
      detail: hit.snippet,
      section: uiText("Nos documentos"),
      run: () => void openItem('doc', hit.slug).then(() => {
        const now = workspace.store.getState().view;
        if (now.kind === 'doc' && now.slug === hit.slug) uiStore.setState({ passage: { slug: hit.slug, query } });
      }),
    }));
  }, []);
  return <CommandPalette commands={commands} passages={passages} />;
}
