import { useEffect, useState } from 'react';
import { uiText } from '../i18n';
import { Button } from '../ui/Button';
import { workspace } from '../workspace/appWorkspace';
import { entryScript } from './newVersion';

const EVERY_MS = 5 * 60_000;

/** A tab left open across a publish keeps the old code: it asks the person to reload, when they choose to. */
export function NewVersionNotice() {
  const [stale, setStale] = useState(false);
  useEffect(() => {
    const mine = entryScript(document.documentElement.outerHTML);
    if (!mine) return;
    const check = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const response = await fetch(location.pathname, { cache: 'no-store', headers: { accept: 'text/html' } });
        const served = response.ok ? entryScript(await response.text()) : null;
        if (served && served !== mine) setStale(true);
      } catch { /* offline: asked again later */ }
    };
    const timer = setInterval(() => void check(), EVERY_MS);
    const seen = () => void check();
    document.addEventListener('visibilitychange', seen);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', seen); };
  }, []);
  if (!stale) return null;
  // Hidden while a workspace opens: the keyboard would reach the button behind that cover.
  return (
    <div role="status" className="sk-float z-50 flex items-center gap-3 p-3 text-caption text-ink in-[body:has([data-cover])]:invisible">
      <p>{uiText("Há uma versão nova do Joinlet. O que você digitou é mantido.")}</p>
      {/* What is still unsent stays in this browser; the workspace's own pending writes go first. */}
      <Button variant="primary" onClick={() => void workspace.flush().catch(() => {}).then(() => location.reload())}>{uiText("Recarregar")}</Button>
    </div>
  );
}
