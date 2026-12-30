import { useEffect, useState } from 'react';
import { authText as uiText } from './messages';
import { getLocale } from '../i18n';
import { Button } from '../ui/Button';
import { uiStore, useUi } from '../ui/uiStore';
import type { RemoteSession } from '../workspace/remote';
import { browserDrafts, draftId, fitDraft, hasOwnWork, itemTitles } from './drafts';
import type { BrowserDraft } from './drafts';

/** Contents already copied by some account on this browser: offered to no other until changed again without one. */
const COPIED_KEY = 'joinlet:drafts-copied';
function copied(): string[] {
  try { const list = JSON.parse(localStorage.getItem(COPIED_KEY) ?? '[]'); return Array.isArray(list) ? list : []; }
  catch { return []; }
}
function markCopied(id: string): void {
  try { localStorage.setItem(COPIED_KEY, JSON.stringify([...copied(), id].slice(-50))); } catch { /* Asked again next time; the server still makes one copy. */ }
}

/** After signing in: offers to copy what was made without an account into a new Cloud workspace. */
export function DraftOffer({ session, example }: { session: RemoteSession; example: () => Record<string, string> }) {
  const [offers, setOffers] = useState<BrowserDraft[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const state = useUi((s) => s.drafts);
  // "Not now" lasts this visit; the workspace menu brings the card back.
  const closedKey = `joinlet:drafts-closed:${session.member}`;
  useEffect(() => {
    let active = true;
    void (async () => {
      const done = new Set(copied()), found: BrowserDraft[] = [];
      for (const draft of await browserDrafts()) if (hasOwnWork(draft.files, example()) && !done.has(await draftId(draft.files))) found.push(draft);
      if (!active) return;
      setOffers(found);
      let closed = false;
      try { closed = sessionStorage.getItem(closedKey) === '1'; } catch { /* Shown. */ }
      uiStore.setState({ drafts: !found.length ? 'none' : closed ? 'closed' : 'open' });
    })().catch(() => {}); // No browser storage, nothing to offer.
    return () => { active = false; };
  }, [closedKey, example]);
  const offer = offers[0];
  if (!offer || state !== 'open') return null;
  const close = () => {
    try { sessionStorage.setItem(closedKey, '1'); } catch { /* Closed until the next load. */ }
    setError(''); uiStore.setState({ drafts: 'closed' });
  };
  const titles = itemTitles(offer.files);
  const { large, full } = fitDraft(offer.files);
  const bring = async () => {
    setBusy(true); setError('');
    try {
      // What the browser holds now, which another tab may have changed since the card appeared.
      const draft = (await browserDrafts()).find((found) => found.namespace === offer.namespace) ?? offer;
      const id = await draftId(draft.files);
      const response = await fetch('/api/remote/import', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-strukt-csrf': session.csrf, 'x-joinlet-workspace': session.repo, 'x-joinlet-locale': getLocale() },
        body: JSON.stringify({ draft: id, files: fitDraft(draft.files).files }),
      });
      if (!response.ok) {
        setError(uiText(response.status === 403 ? 'O limite do plano não permite esta cópia. Seu trabalho continua neste navegador.'
          : 'Não foi possível copiar para a conta. Seu trabalho continua neste navegador; tente novamente ou exporte um ZIP ao sair da conta.'));
        setBusy(false);
        return;
      }
      const made = await response.json() as { id: string };
      markCopied(id);
      const url = new URL(location.href);
      url.searchParams.set('workspace', made.id);
      location.assign(url.href);
    } catch {
      setError(uiText('Não foi possível copiar para a conta. Seu trabalho continua neste navegador; tente novamente ou exporte um ZIP ao sair da conta.'));
      setBusy(false);
    }
  };
  // On a phone it sits mid-screen, clear of the zoom and canvas controls along the edges.
  return <aside aria-label={uiText('Trazer o que você fez sem conta')} className="sk-float fixed bottom-4 left-1/2 z-[60] flex max-h-[60vh] w-[min(28rem,calc(100vw-24px))] -translate-x-1/2 flex-col gap-3 overflow-y-auto rounded-panel p-4 max-sm:bottom-auto max-sm:top-1/2 max-sm:-translate-y-1/2">
    <h2 className="text-title font-semibold">{uiText('Trazer o que você fez sem conta')}</h2>
    <p className="text-body text-muted">{uiText('O workspace “{0}” está salvo só neste navegador. Ele é copiado como um workspace novo: nada da sua conta muda e a cópia daqui continua guardada.', [offer.name])}</p>
    {offer.touched && <p className="text-caption text-muted">{uiText('Mexido pela última vez em {0}.', [new Date(offer.touched).toLocaleString(getLocale(), { dateStyle: 'medium', timeStyle: 'short' })])}</p>}
    <ul className="list-disc pl-5 text-caption">
      {titles.slice(0, 6).map((title, index) => <li key={index}>{title}</li>)}
      {titles.length > 6 && <li>{uiText('e mais {0}', [titles.length - 6])}</li>}
    </ul>
    {large.length > 0 && <p className="text-caption text-danger">{uiText('Fica de fora, por ter mais de 1 MB: {0}. Continua neste navegador. Para levar também, saia da conta, deixe com menos de 1 MB (por exemplo, sem imagens grandes) e entre de novo.', [large.join(', ')])}</p>}
    {full.length > 0 && <p className="text-caption text-danger">{uiText('Fica de fora, porque o workspace passa de 25 MB: {0}. Continua neste navegador. Para levar, saia da conta, apague o que não precisa e entre de novo.', [full.join(', ')])}</p>}
    {error && <p role="alert" className="text-caption text-danger">{error}</p>}
    <div className="flex flex-wrap justify-end gap-2">
      <Button disabled={busy} onClick={close}>{uiText('Agora não')}</Button>
      <Button variant="primary" disabled={busy} onClick={() => void bring()}>{uiText(busy ? 'Copiando…' : 'Trazer para a minha conta')}</Button>
    </div>
  </aside>;
}
