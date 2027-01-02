import { useEffect } from 'react';
import { systemMessage, uiText } from '../i18n';
import { reloadWorkspace, useWorkspace } from '../workspace/appWorkspace';
import { retrySave } from '../workspace/boot';
import { useSyncState } from '../workspace/unsent';
import { DETAIL } from '../i18n/errors';

const dot = 'h-1.5 w-1.5 flex-none rounded-full';

/**
 * Autosave state (spec §11): a dot while saved or saving, "Não salvo" with a retry when writes keep failing, and a
 * permanent warning when the browser blocked storage (memory workspace: nothing of this tab is saved).
 */
export function SaveIndicator() {
  const stored = useWorkspace((s) => s.save);
  const sync = useSyncState();
  const error = useWorkspace((s) => s.saveError);
  const source = useWorkspace((s) => s.source);
  const memory = source?.kind === 'memory';
  // A shared item is saved by its room, not by the autosave: both must be done before this says "Salvo".
  const save = stored === 'saved' && sync === 'saving' ? 'saving' : stored;
  // The connection is back: what failed is written without waiting for "Tentar de novo".
  useEffect(() => {
    if (save !== 'error') return;
    const retry = () => void retrySave();
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [save]);
  if (memory) {
    return (
      <span
        className="flex items-center gap-1.5 px-1 text-caption text-danger"
        role="status" aria-live="polite"
        title={uiText("O navegador está bloqueando o armazenamento deste site: o que você fizer aqui some ao fechar ou recarregar a aba. Para guardar, permita os dados do site (cookies) nas configurações do navegador e recarregue, ou exporte um .zip antes de sair.")}
      >
        <span className={`${dot} bg-danger`} />{uiText("Não salvo · só nesta aba")}</span>
    );
  }
  if (save === 'error') {
    return (
      <span className="flex items-center gap-2 px-1 text-caption text-danger" title={error ? systemMessage(error.split(DETAIL)[0]!) : undefined} role="status" aria-live="polite">
        <span className={`${dot} bg-danger`} />{uiText("Não salvo")}<button type="button" className="rounded-chip border border-line-strong px-2 py-0.5 text-ink hover:bg-panel-2" onClick={() => void retrySave()}>{uiText("Tentar de novo")}</button>{source?.kind === 'folder' && <button type="button" className="rounded-chip border border-line-strong px-2 py-0.5 text-ink hover:bg-panel-2" onClick={() => void reloadWorkspace()}>{uiText("Recarregar")}</button>}
      </span>
    );
  }
  if (sync === 'unwritten') {
    return (
      <span className="flex items-center gap-1.5 px-1 text-caption text-danger" role="status" aria-live="polite" title={uiText("O servidor tem o texto, mas ainda não conseguiu gravá-lo no arquivo.")}>
        <span className={`${dot} bg-danger`} />{uiText("Não salvo no arquivo")}
      </span>
    );
  }
  if (sync === 'offline') {
    return (
      <span className="flex items-center gap-1.5 px-1 text-caption text-danger" role="status" aria-live="polite" title={uiText("As mudanças ainda não chegaram ao servidor. Elas ficam guardadas neste navegador e são enviadas quando a conexão voltar.")}>
        <span className={`${dot} bg-danger`} />{uiText("Não enviado")}
      </span>
    );
  }
  // The normal case stays a quiet dot (the words are for assistive tech and the tooltip); only trouble gets text.
  const text = save === 'saved' ? uiText("Salvo") : uiText("Salvando…");
  return (
    <span className="flex h-8 items-center px-1.5" role="status" aria-live="polite" title={save === 'saved' ? uiText("Salvo: todas as mudanças estão guardadas") : text}>
      <span className={`${dot} ${save === 'saved' ? 'bg-(--sk-diff-added) opacity-70' : 'animate-pulse bg-(--sk-diff-changed)'}`} />
      <span className="sr-only">{text}</span>
    </span>
  );
}
