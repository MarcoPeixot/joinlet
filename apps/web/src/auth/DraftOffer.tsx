import { useEffect, useMemo, useState } from 'react';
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
export function DraftOffer({ session, examples }: { session: RemoteSession; examples: () => Record<string, string>[] }) {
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
      const untouched = examples();
      for (const draft of await browserDrafts()) if (untouched.every((example) => hasOwnWork(draft.files, example)) && !done.has(await draftId(draft.files))) found.push(draft);
      if (!active) return;
      setOffers(found);
      let closed = false;
      try { closed = sessionStorage.getItem(closedKey) === '1'; } catch { /* Shown. */ }
      uiStore.setState({ drafts: !found.length ? 'none' : closed ? 'closed' : 'open' });
    })().catch(() => {}); // No browser storage, nothing to offer.
    return () => { active = false; };
  }, [closedKey, examples]);
  const [picked, setPicked] = useState<string | null>(null);
  const offer = offers.find((draft) => draft.namespace === picked) ?? offers[0];
  const fit = useMemo(() => offer && fitDraft(offer.files), [offer]);
  if (!offer || !fit || state !== 'open') return null;
  const close = () => {
    try { sessionStorage.setItem(closedKey, '1'); } catch { /* Closed until the next load. */ }
    setError(''); uiStore.setState({ drafts: 'closed' });
  };
  const titles = itemTitles(offer.files);
  const { large, full, versions } = fit;
  const date = (touched: number) => new Date(touched).toLocaleString(getLocale(), { dateStyle: 'medium', timeStyle: 'short' });
  const bring = async () => {
    setBusy(true); setError('');
    try {
      // What the browser holds now, which another tab may have changed since the card appeared.
      const draft = (await browserDrafts()).find((found) => found.namespace === offer.namespace) ?? offer;
      const now = fitDraft(draft.files);
      // Nothing is left behind without having been said first.
      if (JSON.stringify([now.large, now.full, now.versions]) !== JSON.stringify([large, full, versions])) {
        setOffers((list) => list.map((other) => (other.namespace === draft.namespace ? draft : other)));
        setError(uiText('O que fica de fora mudou desde que este aviso abriu. Confira e clique de novo.'));
        setBusy(false);
        return;
      }
      const id = await draftId(draft.files);
      const response = await fetch('/api/remote/import', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-strukt-csrf': session.csrf, 'x-joinlet-workspace': session.repo, 'x-joinlet-locale': getLocale() },
        body: JSON.stringify({ draft: id, files: now.files }),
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
    {offers.length > 1 && <fieldset className="flex flex-col gap-1 text-caption" disabled={busy}>
      <legend className="mb-1 font-semibold">{uiText('Há {0} trabalhos neste navegador. Qual levar?', [offers.length])}</legend>
      {offers.map((draft) => <label key={draft.namespace ?? ''} className="flex min-h-8 items-center gap-2">
        <input type="radio" name="joinlet-draft" checked={draft === offer} onChange={() => { setPicked(draft.namespace); setError(''); }} />
        <span>{draft.name}{draft.touched ? ` · ${date(draft.touched)}` : ''}</span>
      </label>)}
    </fieldset>}
    <p className="text-body text-muted">{uiText('O workspace “{0}” está salvo só neste navegador. Ele é copiado como um workspace novo: nada da sua conta muda e a cópia daqui continua guardada.', [offer.name])}</p>
    {offer.touched && <p className="text-caption text-muted">{uiText('Mexido pela última vez em {0}.', [date(offer.touched)])}</p>}
    <ul className="list-disc pl-5 text-caption">
      {titles.slice(0, 6).map((title, index) => <li key={index}>{title}</li>)}
      {titles.length > 6 && <li>{uiText('e mais {0}', [titles.length - 6])}</li>}
    </ul>
    {large.length > 0 && <p className="text-caption text-danger">{uiText('Fica de fora, por ter mais de 1 MB: {0}. Continua neste navegador. Para levar também, saia da conta, deixe com menos de 1 MB (por exemplo, sem imagens grandes) e entre de novo.', [large.join(', ')])}</p>}
    {full.length > 0 && <p className="text-caption text-danger">{uiText('Fica de fora, porque o workspace passa de 25 MB: {0}. Continua neste navegador. Para levar, saia da conta, apague o que não precisa e entre de novo.', [full.join(', ')])}</p>}
    {versions > 0 && <p className="text-caption text-danger">{uiText('Versões antigas que ficam de fora, porque o workspace passa de 25 MB: {0}. Continuam neste navegador.', [versions])}</p>}
    {error && <p role="alert" className="text-caption text-danger">{error}</p>}
    <div className="flex flex-wrap justify-end gap-2">
      <Button disabled={busy} onClick={close}>{uiText('Agora não')}</Button>
      <Button variant="primary" disabled={busy} onClick={() => void bring()}>{uiText(busy ? 'Copiando…' : 'Trazer para a minha conta')}</Button>
    </div>
  </aside>;
}
