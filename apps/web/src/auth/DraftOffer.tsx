import { useEffect, useState } from 'react';
import { authText as uiText } from './messages';
import { Button } from '../ui/Button';
import type { Snapshot } from '../state/diagramStore';
import type { RemoteSession } from '../workspace/remote';
import { browserDrafts, draftId, hasOwnWork } from './drafts';

/** Drafts this account already answered about (copied or declined), by content. The drafts themselves stay. */
const HANDLED_KEY = 'joinlet:drafts-handled';
function handled(): string[] {
  try { const list = JSON.parse(localStorage.getItem(HANDLED_KEY) ?? '[]'); return Array.isArray(list) ? list : []; }
  catch { return []; }
}
function markHandled(key: string): void {
  try { localStorage.setItem(HANDLED_KEY, JSON.stringify([...handled(), key].slice(-50))); } catch { /* Asked again next time; the server still makes one copy. */ }
}

interface Offer { key: string; id: string; name: string; files: Record<string, string> }

/** After signing in: offers to copy what was made without an account into a new Cloud workspace. */
export function DraftOffer({ session, example }: { session: RemoteSession; example: () => Snapshot }) {
  const [offers, setOffers] = useState<Offer[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void (async () => {
      const done = new Set(handled()), found: Offer[] = [];
      for (const draft of await browserDrafts()) {
        const id = await draftId(draft.files), key = `${session.member}:${id}`;
        if (!done.has(key) && await hasOwnWork(draft.files, example).catch(() => true)) found.push({ key, id, name: draft.name, files: draft.files });
      }
      if (active) setOffers(found);
    })().catch(() => {}); // No browser storage, nothing to offer.
    return () => { active = false; };
  }, [session.member, example]);
  const offer = offers[0];
  if (!offer) return null;
  const next = () => { markHandled(offer.key); setError(''); setOffers((list) => list.slice(1)); };
  const bring = async () => {
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/remote/import', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-strukt-csrf': session.csrf, 'x-joinlet-workspace': session.repo },
        body: JSON.stringify({ draft: offer.id, files: offer.files }),
      });
      if (!response.ok) {
        setError(uiText(response.status === 413 ? 'Este trabalho é grande demais para copiar de uma vez. Ele continua neste navegador; saia da conta, exporte um ZIP e importe na conta.'
          : response.status === 403 ? 'O limite do plano não permite esta cópia. Seu trabalho continua neste navegador.'
          : 'Não foi possível copiar para a conta. Seu trabalho continua neste navegador; tente novamente ou exporte um ZIP ao sair da conta.'));
        setBusy(false);
        return;
      }
      const { id } = await response.json() as { id: string };
      markHandled(offer.key);
      const url = new URL(location.href);
      url.searchParams.set('workspace', id);
      location.assign(url.href);
    } catch {
      setError(uiText('Não foi possível copiar para a conta. Seu trabalho continua neste navegador; tente novamente ou exporte um ZIP ao sair da conta.'));
      setBusy(false);
    }
  };
  return <aside aria-label={uiText('Trazer o que você fez sem conta')} className="sk-float fixed bottom-4 left-1/2 z-[60] flex w-[min(28rem,calc(100vw-24px))] -translate-x-1/2 flex-col gap-3 rounded-panel p-4">
    <h2 className="text-title font-semibold">{uiText('Trazer o que você fez sem conta')}</h2>
    <p className="text-body text-muted">{uiText('O workspace “{0}” está salvo só neste navegador. Ele é copiado como um workspace novo: nada da sua conta muda e a cópia daqui continua guardada.', [offer.name])}</p>
    {error && <p role="alert" className="text-caption text-danger">{error}</p>}
    <div className="flex flex-wrap justify-end gap-2">
      <Button disabled={busy} onClick={next}>{uiText('Agora não')}</Button>
      <Button variant="primary" disabled={busy} onClick={() => void bring()}>{uiText(busy ? 'Copiando…' : 'Trazer para a minha conta')}</Button>
    </div>
  </aside>;
}
