import { Suspense, useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { lazyWithRetry } from '../ui/lazyWithRetry';
import { ChunkBoundary } from '../ui/ChunkBoundary';
import { uiText } from '../i18n';
import { SavedTexts } from './SavedTexts';
import { FolderOpen } from 'lucide-react';
import { Button } from '../ui/Button';
import { Logo } from '../ui/Logo';
import { Toast } from '../ui/Toast';
import { bootAgain, reopenFolder, switchToBrowserStorage } from '../workspace/boot';
import type { BootExits, BootPhase } from '../workspace/boot';
import { leaveShare, returnToCloud, sawEndedInvite, signOut, switchAccount } from '../workspace/remoteAccount';
import { hasSavedText } from '../workspace/unsent';
import { showToast } from '../ui/uiStore';
import { appUrl } from '../ui/urls';
import { showProjects } from '../workspace/catalog';
import { errorText } from '../i18n/errors';
import { ErrorText } from '../ui/ErrorText';

const AuthForm = lazyWithRetry(() => import('../auth/AuthForm').then(module => ({ default: module.AuthForm })));

/** The mark in the middle of an empty page, and what there is to say under it. */
export function BootFrame({ children }: { children: ReactNode }) {
  return (
    <div className="relative flex h-full items-start justify-center overflow-y-auto bg-canvas px-5 py-10 sm:items-center">
      <div className="my-auto flex w-full max-w-md flex-col items-center gap-5 text-center">
        {/* No entrance: the same mark is already on screen from app/index.html, and fading it in would blink. */}
        <Logo size={40} />
        {children}
      </div>
      <ChunkBoundary quiet><Toast /></ChunkBoundary>
    </div>
  );
}

/** How long the whole opening may take before the screen says so. app/index.html counts the same until React is here. */
const OPENING_MS = 10_000;

/** `since` is when the wait began, 0 being the page's start; without it, now. Past the deadline this only adds words: nothing is
 *  cancelled, and what was being waited for still opens the app. */
function Opening({ since }: { since?: number }) {
  const [start] = useState(() => since ?? performance.now());
  const [late, setLate] = useState(() => performance.now() >= start + OPENING_MS);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), start + OPENING_MS - performance.now());
    return () => clearTimeout(timer);
  }, [start]);
  return (
    <div role="status" className="flex flex-col items-center gap-5">
      <p className="sk-shimmer font-medium">{uiText("Abrindo workspace…")}</p>
      {late && <>
        <p className="text-body leading-relaxed text-muted">{uiText("Está demorando mais que o normal. Com internet lenta ou um projeto grande, espere mais um pouco. Se nada mudar, recarregue.")}</p>
        <Button variant="ghost" className="border border-current" onClick={() => location.reload()}>{uiText("Recarregar")}</Button>
      </>}
    </div>
  );
}

/** Shown until the workspace is open: loading, the "Reabrir pasta" banner (spec §11) or a failure. */
export function BootScreen({ phase }: { phase: Exclude<BootPhase, { kind: 'ready' }> }) {
  // How many kept texts are on screen; null until the server says who is asking.
  const [kept, setKept] = useState<number | null>(null);
  const denied = phase.kind === 'failed' && !!phase.denied;
  const next = phase.kind === 'before-invite' ? phase.next : null;
  const shown = useCallback((texts: number) => {
    setKept(texts);
    if (texts !== 0) return;
    if (denied) sawEndedInvite();
    // Nothing of this person's to show before the new invite.
    if (next) location.replace(next);
  }, [denied, next]);
  /** Both exits drop the access that shows the kept text: the person decides. */
  const leaving = (go: () => void) => () => {
    if (kept === 0 || !hasSavedText() || window.confirm(uiText("Ir para o seu workspace? Copie antes o texto não enviado: depois de sair deste compartilhamento ele não aparece mais aqui."))) go();
  };
  return (
    <BootFrame>
        {phase.kind === 'loading' && <Opening since={phase.since} />}
        {phase.kind === 'needs-remote-auth' && <ChunkBoundary><Suspense fallback={<Opening since={0} />}><AuthForm mcpUrl={phase.mcpUrl} /></Suspense></ChunkBoundary>}
        {/* Nobody is signed in: say that text is waiting, show none of it. */}
        {phase.kind === 'needs-remote-auth' && hasSavedText() && <p role="status" className="text-caption text-muted">{uiText("Há texto não enviado guardado neste navegador. Entre com a mesma conta que o digitou para recuperá-lo.")}</p>}
        {phase.kind === 'before-invite' && (
          <div role="alert" data-state="open" className="sk-anim-pop sk-float flex flex-col items-center gap-4 rounded-[18px] p-6">
            <p>{uiText("Você tem texto que não foi enviado. Copie antes de continuar: no novo convite ele não aparece.")}</p>
            <SavedTexts onShown={shown} />
            <Button variant="primary" onClick={() => { if (kept !== null || window.confirm(uiText("Continuar sem ver o texto não enviado? Depois ele não aparece mais aqui."))) location.assign(phase.next); }}>{uiText("Continuar para o novo convite")}</Button>
          </div>
        )}
        {phase.kind === 'failed' && (
          <div role="alert" data-state="open" className="sk-anim-pop sk-float flex flex-col items-center gap-4 rounded-[18px] p-6">
            <p className="text-danger"><ErrorText text={phase.message} /></p>
            <SavedTexts onShown={shown} />
            {phase.denied && (
              <div className="flex flex-wrap justify-center gap-2">
                <Button variant="primary" onClick={leaving(() => void leaveShare())}>{uiText("Ir para o meu workspace")}</Button>
                <Button onClick={leaving(() => void switchAccount().catch((error: unknown) => showToast(errorText(error))))}>{uiText("Entrar com outra conta")}</Button>
              </div>
            )}
            <div className="flex gap-2">
              <Button variant={phase.denied ? 'ghost' : 'primary'} onClick={() => void bootAgain()}>{uiText("Tentar de novo")}</Button>
              {!phase.remote && <><Button onClick={() => void switchToBrowserStorage()}>{uiText("Usar o navegador")}</Button><Button onClick={showProjects}>{uiText("Meus projetos")}</Button></>}
            </div>
            {phase.exits && <RemoteExits exits={phase.exits} />}
          </div>
        )}
        {phase.kind === 'needs-permission' && (
          <div role="alert" data-state="open" className="sk-anim-pop sk-float flex flex-col items-center gap-4 rounded-[18px] p-6">
            <p className="leading-relaxed">{uiText("O navegador precisa da sua permissão para abrir de novo a pasta")} <strong>{phase.folder}</strong>.
            </p>
            <div className="flex gap-2">
              <Button variant="primary" icon={<FolderOpen size={14} />} onClick={() => void reopenFolder()}>{uiText("Reabrir pasta")}</Button>
              <Button onClick={() => void switchToBrowserStorage()}>{uiText("Usar o navegador")}</Button>
              <Button onClick={showProjects}>{uiText("Meus projetos")}</Button>
            </div>
          </div>
        )}
    </BootFrame>
  );
}

/** A hosted workspace that cannot open (e.g. GitHub unavailable) still lets its owner leave it. */
function RemoteExits({ exits }: { exits: BootExits }) {
  const leave = (action: () => Promise<void>) => void action().then(() => location.assign(appUrl()), (error: unknown) => showToast(errorText(error)));
  return (
    <div className="flex flex-col items-center gap-2 border-t border-line pt-4">
      {exits.repo && <p className="text-caption text-muted">{uiText("Seus workspaces do Joinlet Cloud continuam salvos.")}</p>}
      <div className="flex flex-wrap justify-center gap-2">
        {exits.repo && <Button onClick={() => leave(() => returnToCloud(exits.csrf, exits.repo!))}>{uiText("Voltar ao Joinlet Cloud")}</Button>}
        <Button variant="ghost" onClick={() => leave(() => signOut(exits.csrf))}>{uiText("Sair da conta")}</Button>
      </div>
    </div>
  );
}
