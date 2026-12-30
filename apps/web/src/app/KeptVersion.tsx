import { ErrorText } from '../ui/ErrorText';
import { useState } from 'react';
import { uiText } from '../i18n';

export const keptButton = 'rounded-control border border-line px-2 py-1 font-medium hover:border-accent disabled:opacity-50';

/** A version that lost its place but was kept: where it is, and the way back to it. */
export function KeptVersion({ message, undo, onClose }: { message: string; undo?: () => Promise<unknown>; onClose(): void }) {
  const [refused, setRefused] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-line pt-2">
      <p className="min-w-0 flex-1">{refused ? uiText('O arquivo mudou depois da escolha, então ela não foi desfeita.') : <ErrorText text={message} />}</p>
      {!refused && undo && <button type="button" className={keptButton} onClick={() => void undo().catch(() => setRefused(true))}>{uiText('Voltar para a outra versão')}</button>}
      <button type="button" className={keptButton} onClick={onClose}>{uiText('Fechar')}</button>
    </div>
  );
}
