import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { uiText } from '../i18n';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { useUi } from '../ui/uiStore';
import { workspace } from '../workspace/appWorkspace';
import { entryScript } from './newVersion';

const EVERY_MS = 5 * 60_000;
const CLOSED = 'joinlet:closed-version';
/** The version whose notice was closed: it does not come back, in any tab, until the next one. */
let closed: string | null = null;
function wasClosed(version: string): boolean {
  try { closed = localStorage.getItem(CLOSED) ?? closed; } catch { /* Blocked storage: closed in this tab. */ }
  return version === closed;
}

/** A tab left open across a publish keeps the old code: it asks the person to reload, when they choose to. */
export function NewVersionNotice() {
  const [newer, setNewer] = useState<string | null>(null);
  const presenting = useUi((s) => s.presenting);
  useEffect(() => {
    const mine = entryScript(document.documentElement.outerHTML);
    if (!mine) return;
    const check = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const response = await fetch(location.pathname, { cache: 'no-store', headers: { accept: 'text/html' } });
        const served = response.ok ? entryScript(await response.text()) : null;
        if (served) setNewer(served === mine || wasClosed(served) ? null : served);
      } catch { /* offline: asked again later */ }
    };
    const timer = setInterval(() => void check(), EVERY_MS);
    const seen = () => void check();
    document.addEventListener('visibilitychange', seen);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', seen); };
  }, []);
  if (!newer || presenting) return null;
  const close = () => {
    closed = newer;
    try { localStorage.setItem(CLOSED, newer); } catch { /* Blocked storage: closed in this tab. */ }
    setNewer(null);
  };
  return (
    // A strip above the app, taking room instead of floating, like the draft offer: it covers no button.
    <div role="status" className="sk-float mx-2 mt-2 flex shrink-0 items-center gap-3 rounded-panel px-3 py-2 text-caption text-ink">
      <p className="min-w-0 flex-1">{uiText("Há uma versão nova do Joinlet. O que você digitou é mantido.")}</p>
      {/* What is still unsent stays in this browser; the workspace's own pending writes go first. */}
      <Button variant="primary" onClick={() => void workspace.flush().catch(() => {}).then(() => location.reload())}>{uiText("Recarregar")}</Button>
      <IconButton label={uiText("Fechar")} onClick={close}><X /></IconButton>
    </div>
  );
}
