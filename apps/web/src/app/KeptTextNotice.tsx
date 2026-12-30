import { useState } from 'react';
import { useStore } from 'zustand';
import { uiText } from '../i18n';
import { Button } from '../ui/Button';
import { accessStore } from '../workspace/accessEnded';
import { dropKept, keptStore, otherAccount } from '../workspace/unsent';

/** What the server refused stays on screen (and across reloads) until the person has taken it. */
export function KeptTextNotice({ repo, member }: { repo: string | undefined; member?: string }) {
  const entry = useStore(keptStore, (state) => state.kept.find((kept) => kept.repo === repo && !otherAccount(kept.member, member)));
  const [copied, setCopied] = useState<string | null>(null);
  // Once the access ended this tab no longer knows who is signed in: `LiveNotices` asks before showing anything.
  const ended = useStore(accessStore, (state) => state.ended !== null);
  if (!entry || ended) return null;
  return (
    <div role="alertdialog" aria-label={uiText("Texto não aceito")} className="sk-float fixed bottom-20 left-1/2 z-50 flex w-[min(560px,92vw)] -translate-x-1/2 flex-col gap-2 p-3 text-caption text-ink">
      <p>{uiText("O servidor não aceitou o que foi escrito em \"{0}\". O texto está abaixo, para copiar.", [entry.title ?? entry.item.slice(entry.item.indexOf(':') + 1)])}</p>
      {entry.unstored && <p className="text-danger">{uiText("O armazenamento do navegador está cheio: copie o texto antes de recarregar ou fechar.")}</p>}
      <textarea readOnly aria-label={uiText("Texto não aceito")} value={entry.text} rows={5} className="w-full rounded-control border border-line bg-panel-2 p-2 font-mono" onFocus={(event) => event.currentTarget.select()} />
      <div className="flex justify-end gap-2">
        <Button onClick={() => dropKept(entry.key)}>{uiText("Descartar")}</Button>
        <Button onClick={() => void navigator.clipboard.writeText(entry.text).then(() => setCopied(entry.key), () => {})}>{copied === entry.key ? uiText("Copiado") : uiText("Copiar o texto")}</Button>
      </div>
    </div>
  );
}
