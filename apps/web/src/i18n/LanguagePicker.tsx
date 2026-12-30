import { Languages } from 'lucide-react';
import { ErrorText } from '../ui/ErrorText';
import { errorText } from './errors';
import { useState } from 'react';
import { changeLocale, getLocale, type Locale } from './index';
import './language.css';

export function LanguagePicker() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const en = getLocale() === 'en';
  return <span className="joinlet-language">
    <Languages size={15} aria-hidden />
    <select aria-label={en ? 'Language' : 'Idioma'} value={getLocale()} disabled={busy} onChange={async event => {
      const next = event.target.value as Locale;
      setBusy(true); setError(null);
      try { await changeLocale(next); } catch (cause) { setError(errorText(cause)); setBusy(false); }
    }}>
      <option value="pt-BR">PT-BR</option><option value="en">EN</option>
    </select>
    {error && <span role="alert"><ErrorText text={error} /></span>}
  </span>;
}
