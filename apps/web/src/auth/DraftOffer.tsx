import { useEffect, useMemo, useState } from 'react';
import { authText as uiText } from './messages';
import { getLocale } from '../i18n';
import { Button } from '../ui/Button';
import { uiStore, useUi } from '../ui/uiStore';
import type { RemoteSession } from '../workspace/remote';
import { browserDrafts, copied, draftId, fitDraft, hasOwnWork, itemTitles, markCopied } from './drafts';
import type { BrowserDraft } from './drafts';
import { errorText } from '../i18n/errors';
import { ErrorText } from '../ui/ErrorText';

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
  // A strip of its own above the app, taking room instead of floating: it can cover nothing. A phone keeps it low:
  // what only explains is left to screen readers, what the person decides on stays.
  return <aside aria-label={uiText('Trazer o que você fez sem conta')} className="sk-float mx-2 mt-2 flex max-h-[45vh] shrink-0 flex-col gap-3 rounded-panel px-4 py-3 sm:flex-row sm:items-end max-sm:gap-1.5 max-sm:px-3 max-sm:py-2">
    <div className="flex min-h-0 min-w-0 flex-col gap-1 overflow-y-auto max-sm:gap-0.5 sm:max-h-full sm:flex-1 sm:self-stretch">
    <h2 className="text-title font-semibold max-sm:text-body">{uiText('Trazer o que você fez sem conta')}</h2>
    {offers.length > 1 && <fieldset className="flex min-w-0 shrink-0 flex-col gap-1 text-caption max-sm:flex-row max-sm:gap-4 max-sm:overflow-x-auto max-sm:whitespace-nowrap" disabled={busy}>
      <legend className="mb-1 font-semibold max-sm:sr-only">{uiText('Há {0} trabalhos neste navegador. Qual levar?', [offers.length])}</legend>
      {offers.map((draft) => <label key={draft.namespace ?? ''} className="flex min-h-8 shrink-0 items-center gap-2">
        <input type="radio" name="joinlet-draft" checked={draft === offer} onChange={() => { setPicked(draft.namespace); setError(''); }} />
        <span>{draft.name}{draft.touched ? ` · ${date(draft.touched)}` : ''}</span>
      </label>)}
    </fieldset>}
    <p className="text-body text-muted max-sm:sr-only">{uiText('O workspace “{0}” está salvo só neste navegador. Ele é copiado como um workspace novo: nada da sua conta muda e a cópia daqui continua guardada.', [offer.name])}</p>
    <ul role="list" className="shrink-0 truncate text-caption sm:flex sm:flex-wrap sm:gap-x-3 sm:whitespace-normal">
      {titles.slice(0, 6).map((title, index) => <li key={index} className="mr-3 inline sm:mr-0">{title}</li>)}
      {titles.length > 6 && <li className="inline">{uiText('e mais {0}', [titles.length - 6])}</li>}
    </ul>
    {offer.touched && <p className="text-caption text-muted max-sm:sr-only">{uiText('Mexido pela última vez em {0}.', [date(offer.touched)])}</p>}
    {large.length > 0 && <p className="text-caption text-danger">{uiText('Fica de fora, por ter mais de 1 MB: {0}. Continua neste navegador. Para levar também, saia da conta, deixe com menos de 1 MB (por exemplo, sem imagens grandes) e entre de novo.', [large.join(', ')])}</p>}
    {full.length > 0 && <p className="text-caption text-danger">{uiText('Fica de fora, porque o workspace passa de 25 MB: {0}. Continua neste navegador. Para levar, saia da conta, apague o que não precisa e entre de novo.', [full.join(', ')])}</p>}
    {versions > 0 && <p className="text-caption text-danger">{uiText('Versões antigas que ficam de fora, porque o workspace passa de 25 MB: {0}. Continuam neste navegador.', [versions])}</p>}
    {error && <p role="alert" className="text-caption text-danger"><ErrorText text={errorText(error)} /></p>}
    </div>
    <div className="flex shrink-0 flex-wrap justify-end gap-2">
      <Button disabled={busy} onClick={close}>{uiText('Agora não')}</Button>
      <Button variant="primary" disabled={busy} onClick={() => void bring()}>{uiText(busy ? 'Copiando…' : 'Trazer para a minha conta')}</Button>
    </div>
  </aside>;
}
