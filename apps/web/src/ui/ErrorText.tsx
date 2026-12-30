import { useState } from 'react';
import { uiText } from '../i18n';
import { DETAIL } from '../i18n/errors';

/** An `errorText` result: the sentence, with the technical detail collapsed after it. Valid inside a `<p>`. */
export function ErrorText({ text }: { text: string }) {
  const [sentence, detail] = text.split(DETAIL);
  const [open, setOpen] = useState(false);
  if (detail === undefined) return <>{sentence}</>;
  return (
    <>
      {sentence}{' '}
      <button type="button" className="underline underline-offset-2" aria-expanded={open} onClick={() => setOpen(!open)}>{uiText('Detalhe técnico')}</button>
      {open && <span className="mt-1 block break-words font-mono text-meta opacity-80">{detail}</span>}
    </>
  );
}
