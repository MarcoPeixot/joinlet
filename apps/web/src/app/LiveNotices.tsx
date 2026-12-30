import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import { uiText } from '../i18n';
import { Button } from '../ui/Button';
import { showToast } from '../ui/uiStore';
import { appUrl } from '../ui/urls';
import { accessStore } from '../workspace/accessEnded';
import { collaborationSession } from '../workspace/boot';
import { useCollaborationView } from '../workspace/collaborationView';
import { leaveShare, signInAgain, signOut } from '../workspace/remoteAccount';
import { unsentStore, useSyncState } from '../workspace/unsent';
import { SavedTexts } from './SavedTexts';
import { errorText } from '../i18n/errors';
import { ErrorText } from '../ui/ErrorText';

/** Longer than a normal connection takes, short enough that nobody stares at a blank screen. */
const PATIENCE_MS = 2500;
const card = 'sk-float fixed left-1/2 z-50 flex w-[min(560px,92vw)] -translate-x-1/2 flex-col gap-2 p-3 text-caption text-ink';

/** What the live session has to say: access ended, no live connection yet, or text the server could not write. */
export function LiveNotices() {
  const ended = useStore(accessStore, (state) => state.ended);
  const { client, status } = useCollaborationView();
  const unwritten = useSyncState() === 'unwritten';
  const full = useStore(unsentStore, (state) => state.full);
  const tooBig = useStore(unsentStore, (state) => state.tooBig);
  const waiting = client !== null && !client.ready && !client.fatal;
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!waiting) return;
    const timer = setTimeout(() => setSlow(true), PATIENCE_MS);
    return () => clearTimeout(timer);
  }, [waiting, client]);
  const session = collaborationSession();
  if (!session) return null;
  if (ended) {
    const leave = () => void signOut(session.csrf).then(() => location.assign(appUrl()), (error: unknown) => showToast(errorText(error)));
    return (
      <div role="alertdialog" aria-label={uiText("Acesso encerrado")} className={`${card} top-20 max-h-[70vh] overflow-y-auto`}>
        <p><ErrorText text={errorText(ended.message)} /></p>
        <SavedTexts apiBase={session.apiBase} />
        <div className="flex flex-wrap justify-end gap-2">
          {ended.kind === 'signed-out'
            ? <Button variant="primary" onClick={() => signInAgain(session.mode === 'cloud' ? session.repo : null)}>{uiText("Entrar de novo")}</Button>
            // A guest has no account here to sign out of: just the way back to their own.
            : !session.owner ? <Button variant="primary" onClick={() => { if (window.confirm(uiText("Ir para o seu workspace? Copie antes o texto não enviado: depois de sair deste compartilhamento ele não aparece mais aqui."))) void leaveShare(); }}>{uiText("Ir para o meu workspace")}</Button>
            : <>
              <Button onClick={() => { if (window.confirm(uiText("Sair da conta? O texto não enviado continua guardado neste navegador."))) leave(); }}>{uiText("Sair da conta")}</Button>
              <Button variant="primary" onClick={() => { if (window.confirm(uiText("Ir para o seu workspace? O texto não enviado continua guardado neste navegador."))) location.assign(appUrl()); }}>{uiText("Trocar de workspace")}</Button>
            </>}
        </div>
      </div>
    );
  }
  if (slow && client && !client.ready) {
    return (
      <div role="status" className={`${card} top-20`}>
        <p>{uiText("Sem conexão ao vivo. Você vê a última versão salva, somente leitura; ela pode não ter as mudanças mais recentes.")}</p>
        {client.dirty && <p>{uiText("O texto guardado neste navegador é enviado quando a conexão voltar.")}</p>}
        <div className="flex justify-end"><Button onClick={() => client.retryNow()}>{uiText("Tentar de novo")}</Button></div>
      </div>
    );
  }
  if (unwritten && status) {
    return (
      <div role="status" className={`${card} top-20`}>
        <p>{tooBig ? uiText("O documento passou de 1 MB e não é gravado no arquivo. Divida-o ou apague um trecho.") : full ? uiText("O texto está guardado no servidor, mas não foi gravado no arquivo. O workspace está cheio: apague itens ou versões que não usa. O Joinlet tenta de novo sozinho.") : uiText("O texto está guardado no servidor, mas ainda não foi gravado no arquivo. O Joinlet vai tentar de novo sozinho.")}</p>
      </div>
    );
  }
  return null;
}
