import { uiText } from '../i18n';
import { useEffect, useState } from 'react';
import { setDockTarget, useDockOpen } from '../ui/dock';
import { useIsMobile } from '../ui/useBreakpoint';
import { dockMaxWidth, dockPanelWidth } from '../ui/room';
import { PanelDivider } from '../ui/PanelDivider';
import { setDockWidth, useUi } from '../ui/uiStore';

/** A reserved, resizable column: the canvas and the chat never cover one another. */
export function RightDock() {
  const mobile = useIsMobile();
  const open = useDockOpen() && !mobile;
  const savedWidth = useUi(s => s.dockWidth);
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  useEffect(() => { const resize = () => setViewportWidth(window.innerWidth); window.addEventListener('resize', resize); return () => window.removeEventListener('resize', resize); }, []);
  const max = dockMaxWidth(viewportWidth);
  const width = dockPanelWidth(viewportWidth,savedWidth);
  const [dragging, setDragging] = useState(false);
  // It slides by CSS: what opens in here has to show without the file of the animations.
  return <div role={open ? 'region' : undefined} aria-label={open ? uiText("Área de painéis") : undefined} style={{ width: open ? width : 0 }} className={`sk-right-dock relative h-full shrink-0 overflow-hidden ${dragging ? '' : 'transition-[width] duration-300 ease-sk'}`}>
    <div ref={setDockTarget} className="relative h-full" style={{ width }} />
    {open && <PanelDivider label={uiText("Redimensionar painel lateral")} side="left" value={width} min={320} max={max} initial={384} onChange={setDockWidth} onDragging={setDragging} />}
  </div>;
}
