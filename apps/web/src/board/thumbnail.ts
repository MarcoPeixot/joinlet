import type { DiagramSnapshot } from '@strukt/workspace';
import { useEffect, useState } from 'react';
import type { IconDef } from '../diagram/icons/registry';
import { untilDrawn } from '../diagram/icons/registry';
import { loadDiagramIcons, renderDiagramSvg } from '../export/svg';
import type { Theme } from '../ui/theme';

/**
 * Live diagram preview for a Overview card, as an <img> data URL (an image cannot run anything in the SVG).
 * Routes are dropped on purpose: every edge takes the cheap orthogonal fallback, never the router.
 */
export async function diagramThumbnail(snapshot: DiagramSnapshot, theme: Theme): Promise<string | null> {
  return picture(snapshot, theme, await loadDiagramIcons(snapshot.model));
}

function picture(snapshot: DiagramSnapshot, theme: Theme, icons: Record<string, IconDef | null>): string | null {
  if (!snapshot.model.order.length) return null;
  const layout = { nodes: snapshot.layout.nodes, edges: {} };
  const svg = renderDiagramSvg(snapshot.model, layout, { theme, icons, background: false, padding: 16 });
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** Re-renders at most every 200 ms while the diagram changes. */
export function useDiagramThumbnail(snapshot: DiagramSnapshot | undefined, theme: Theme): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!snapshot) return;
    let stop = () => {};
    const timer = setTimeout(() => {
      stop = untilDrawn(() => loadDiagramIcons(snapshot.model), (icons) => setUrl(picture(snapshot, theme, icons)));
    }, 200);
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [snapshot, theme]);
  return url;
}
