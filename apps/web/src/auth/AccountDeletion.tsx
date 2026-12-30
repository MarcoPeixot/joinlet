import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Trash2 } from 'lucide-react';
import { PASSWORD_MAX_INPUT_LENGTH } from '@strukt/workspace/password-policy';
import { authText as uiText } from './messages';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';
import { appUrl } from '../ui/urls';
import { authFieldClass, authRequest } from './client';
import { errorText } from '../i18n/errors';
import { ErrorText } from '../ui/ErrorText';

const ERASED = [
  'Seus workspaces do Joinlet Cloud, com diagramas, documentos, versões e comentários.',
  'Links de convite e o acesso das pessoas convidadas.',
  'Chaves de provedor de IA e conexões de repositório salvas na sua conta.',
  'Autorizações do GitHub e de agentes (MCP), e todas as suas sessões abertas.',
];

/** Deletes the signed-in account and its data on the server; asks for the password again (or a recent sign-in with GitHub). */
export function AccountDeletion() {
  const [account, setAccount] = useState<{ password: boolean; csrf: string } | null>(null);
  useEffect(() => { let active = true; void authRequest<{ password: boolean; csrf: string }>('me').then(value => { if (active) setAccount(value); }).catch(() => {}); return () => { active = false; }; }, []);
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!account) return null;
  const close = () => { if (busy) return; setOpen(false); setPassword(''); setUnderstood(false); setError(''); };
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setError(''); setBusy(true);
    try {
      await authRequest('delete-account', account.password ? { password } : {}, account.csrf);
      sessionStorage.removeItem('joinlet:place:session'); // signed out on purpose; inline: importing place.ts here splits a boot chunk
      location.assign(appUrl());
    } catch (cause) { setError(errorText(cause)); setBusy(false); }
  };
  return <div className="mt-4 border-t border-line pt-3">
    <Button variant="danger" icon={<Trash2 size={14} />} onClick={() => setOpen(true)}>{uiText('Excluir conta')}</Button>
    <Modal open={open} onClose={close} label={uiText('Excluir conta')} icon={<Trash2 size={16} />} width={500} closeLabel={busy ? null : uiText('Fechar')}>
      <form onSubmit={event => void submit(event)} aria-label={uiText('Excluir conta')} className="flex flex-col gap-4 p-5">
        <p className="text-body leading-relaxed">{uiText('Isto apaga sua conta e tudo o que está ligado a ela no servidor do Joinlet. Não há como desfazer.')}</p>
        <ul className="flex list-disc flex-col gap-1 pl-5 text-body text-muted">{ERASED.map(item => <li key={item}>{uiText(item)}</li>)}</ul>
        <p className="text-caption text-muted">{uiText('Não apagamos nada nos seus repositórios do GitHub nem nas suas pastas locais. A autorização do Joinlet também pode ser revogada nas configurações do GitHub.')}</p>
        {account.password
          ? <label className="text-body">{uiText('Digite sua senha para confirmar')}<input className={authFieldClass} required autoFocus type="password" autoComplete="current-password" maxLength={PASSWORD_MAX_INPUT_LENGTH} value={password} onChange={event => setPassword(event.target.value)} disabled={busy} /></label>
          : <p className="text-caption text-muted">{uiText('Sua conta entra só com o GitHub. Por segurança, só é possível excluir logo depois de entrar: se pedirem, saia, entre de novo e tente em até 10 minutos.')}</p>}
        <label className="flex items-start gap-2 text-body"><input type="checkbox" className="mt-1" checked={understood} onChange={event => setUnderstood(event.target.checked)} disabled={busy} />{uiText('Entendo que a exclusão é permanente.')}</label>
        {error && <p role="alert" className="text-caption text-danger"><ErrorText text={error} /></p>}
        <div className="flex justify-end gap-2">
          <Button disabled={busy} onClick={close}>{uiText('Cancelar')}</Button>
          <Button type="submit" variant="danger" disabled={busy || !understood || (account.password && !password)}>{uiText(busy ? 'Aguarde…' : 'Excluir conta para sempre')}</Button>
        </div>
      </form>
    </Modal>
  </div>;
}
