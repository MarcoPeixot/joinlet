import { useState } from 'react';
import { uiText } from '../i18n';
import { Button } from '../ui/Button';
import { keptStore, otherAccount, unsentEntries } from '../workspace/unsent';

/** What was typed here and never reached the workspace, to be copied by someone who can no longer get in. */
export function SavedTexts({ repo, member }: { repo: string; member?: string }) {
  const [copied, setCopied] = useState<string | null>(null);
  const texts = [...unsentEntries(repo, member), ...keptStore.getState().kept.filter((kept) => kept.repo === repo && !otherAccount(kept.member, member))].filter((entry) => entry.text);
  return texts.map(({ key, item, text, title }) => {
    const label = uiText("Texto de \"{0}\" que não foi enviado", [title ?? item.slice(item.indexOf(':') + 1)]);
    return (
      <div key={key} className="flex w-full flex-col gap-2 text-left">
        <p>{label}</p>
        <textarea readOnly aria-label={label} value={text} rows={4} className="w-full rounded-control border border-line bg-panel-2 p-2 font-mono text-caption" onFocus={(event) => event.currentTarget.select()} />
        <Button onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(key), () => {})}>{copied === key ? uiText("Copiado") : uiText("Copiar o texto")}</Button>
      </div>
    );
  });
}
