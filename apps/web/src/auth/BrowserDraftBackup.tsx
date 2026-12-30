import { useEffect, useState } from 'react';
import { readFiles, slugify } from '@strukt/workspace';
import { authText as uiText } from './messages';
import { Button } from '../ui/Button';
import { errorText } from '../i18n/errors';
import { ErrorText } from '../ui/ErrorText';

/** Switching the hosted app from preview to accounts must leave existing browser drafts recoverable. */
export function BrowserDraftBackup() {
  const [drafts, setDrafts] = useState<{ namespace: string | null; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void (async () => {
      const { browserDrafts } = await import('./drafts');
      const found = await browserDrafts();
      if (active) setDrafts(found);
    })().catch(() => {});
    return () => { active = false; };
  }, []);
  if (!drafts.length) return null;
  const backup = async (draft: typeof drafts[number]) => {
    setBusy(true); setError('');
    try {
      const { createIdbAdapter } = await import('../workspace/idb');
      const { zipFiles } = await import('@strukt/workspace/zip');
      const { downloadBlob } = await import('../export/png');
      downloadBlob(new Blob([zipFiles(await readFiles(createIdbAdapter(draft.namespace), () => true))], { type: 'application/zip' }), `${slugify(draft.name)}.zip`);
    } catch { setError(uiText('Não foi possível exportar o rascunho. Seus dados continuam neste navegador.')); }
    finally { setBusy(false); }
  };
  return <aside className="w-full rounded-panel border border-line bg-panel p-4 text-left">
    <p className="text-caption text-muted">{uiText('O que você fez sem conta continua neste navegador. Depois de entrar, você pode copiar para a conta com um clique, ou exportar um ZIP agora.')}</p>
    {drafts.map(draft => <Button key={draft.namespace ?? 'legacy'} className="mt-3 max-w-full" disabled={busy} onClick={() => void backup(draft)}>{uiText('Exportar rascunho: {0}', [draft.name])}</Button>)}
    {error && <p role="alert" className="mt-2 text-caption text-danger"><ErrorText text={errorText(error)} /></p>}
  </aside>;
}
