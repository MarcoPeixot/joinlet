import { useEffect, useState } from 'react';
import { uiText } from '../i18n';
import { Button } from '../ui/Button';
import { authorOf, hasSavedText, textsOf } from '../workspace/unsent';

/**
 * What was typed here and never reached the workspace, to be copied by who typed it. Only the server says who that is,
 * asked now: the tab may have changed hands. Signed out, it only says that there is something.
 */
export function SavedTexts({ apiBase = '/api', onShown }: { apiBase?: string; onShown?: (texts: number) => void }) {
  const [copied, setCopied] = useState<string | null>(null);
  const [asked, setAsked] = useState<{ author?: string; unanswered?: boolean } | null>(null);
  const waiting = hasSavedText();
  useEffect(() => {
    if (!waiting) return;
    let on = true;
    void fetch(`${apiBase}/remote/session`)
      .then((response) => response.status < 500 ? response.json() : Promise.reject(new Error()))
      .then((body: { member?: string; account?: string }) => ({ author: authorOf(body) }), () => ({ unanswered: true }))
      .then((answer) => { if (on) setAsked(answer); });
    return () => { on = false; };
  }, [apiBase, waiting]);
  // After the answer: whoever acts on it may drop the cookie that told the server who is asking.
  const shown = !waiting ? 0 : asked?.author ? textsOf(asked.author).length : null;
  useEffect(() => { if (shown !== null) onShown?.(shown); }, [shown, onShown]);
  if (!asked) return null;
  if ('unanswered' in asked) return <p>{uiText("Há texto não enviado guardado neste navegador. Não deu para saber agora quem o digitou: recarregue a página para tentar de novo.")}</p>;
  if (!asked.author) return <p>{uiText("Há texto não enviado guardado neste navegador. Entre com a mesma conta que o digitou para recuperá-lo.")}</p>;
  const texts = textsOf(asked.author);
  // A guest's copy shows only under the invite that typed it: opening another link hides it.
  const guest = !/^(u|gh):/.test(asked.author) && texts.length > 0;
  return <>{guest && <p className="text-caption">{uiText("Copie o texto antes de abrir um link novo: ele só aparece neste acesso.")}</p>}{texts.map(({ key, item, text, title }) => {
    const label = uiText("Texto de \"{0}\" que não foi enviado", [title ?? item.slice(item.indexOf(':') + 1)]);
    return (
      <div key={key} className="flex w-full flex-col gap-2 text-left">
        <p>{label}</p>
        <textarea readOnly aria-label={label} value={text} rows={4} className="w-full rounded-control border border-line bg-panel-2 p-2 font-mono text-caption" onFocus={(event) => event.currentTarget.select()} />
        <Button onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(key), () => {})}>{copied === key ? uiText("Copiado") : uiText("Copiar o texto")}</Button>
      </div>
    );
  })}</>;
}
