import { Suspense } from 'react';
import { lazyWithRetry } from '../ui/lazyWithRetry';
import { ChunkBoundary } from '../ui/ChunkBoundary';
import { uiText } from '../i18n';
import { FolderOpen } from 'lucide-react';
import { m } from 'motion/react';
import { Button } from '../ui/Button';
import { Logo } from '../ui/Logo';
import { POP } from '../ui/motion';
import { Toast } from '../ui/Toast';
import { bootWorkspace, reopenFolder, switchToBrowserStorage } from '../workspace/boot';
import type { BootExits, BootPhase } from '../workspace/boot';
import { leaveLink, returnToCloud, signOut, switchAccount } from '../workspace/remoteAccount';
import { readPlace } from '../workspace/place';
import { showToast } from '../ui/uiStore';
import { appUrl } from '../ui/urls';
import { showProjects } from '../workspace/catalog';

const SavedTexts = lazyWithRetry(() => import('./SavedTexts').then(module => ({ default: module.SavedTexts })));
const AuthForm = lazyWithRetry(() => import('../auth/AuthForm').then(module => ({ default: module.AuthForm })));

/** Shown until the workspace is open: loading, the "Reabrir pasta" banner (spec §11) or a failure. */
export function BootScreen({ phase }: { phase: Exclude<BootPhase, { kind: 'ready' }> }) {
  return (
    <div className="relative flex h-full items-start justify-center overflow-y-auto bg-canvas px-5 py-10 sm:items-center">
      <div className="my-auto flex w-full max-w-md flex-col items-center gap-5 text-center">
        <m.div initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.3 }}>
          <Logo size={40} />
        </m.div>
        {phase.kind === 'loading' && <p className="sk-shimmer font-medium">{uiText("Abrindo workspace…")}</p>}
        {phase.kind === 'needs-remote-auth' && <ChunkBoundary><Suspense fallback={<p>{uiText('Carregando…')}</p>}><AuthForm mcpUrl={phase.mcpUrl} /></Suspense></ChunkBoundary>}
        {phase.kind === 'needs-remote-auth' && <Leftover />}
        {phase.kind === 'failed' && (
          <m.div role="alert" className="sk-float flex flex-col items-center gap-4 rounded-[18px] p-6" {...POP}>
            <p className="text-danger">{phase.message}</p>
            <Leftover />
            {phase.denied && (
              <div className="flex flex-wrap justify-center gap-2">
                <Button variant="primary" onClick={leaveLink}>{uiText("Ir para o meu workspace")}</Button>
                <Button onClick={() => void switchAccount().catch((error: unknown) => showToast(error instanceof Error ? error.message : String(error)))}>{uiText("Entrar com outra conta")}</Button>
              </div>
            )}
            <div className="flex gap-2">
              <Button variant={phase.denied ? 'ghost' : 'primary'} onClick={() => void bootWorkspace()}>{uiText("Tentar de novo")}</Button>
              {!phase.remote && <><Button onClick={() => void switchToBrowserStorage()}>{uiText("Usar o navegador")}</Button><Button onClick={showProjects}>{uiText("Meus projetos")}</Button></>}
            </div>
            {phase.exits && <RemoteExits exits={phase.exits} />}
          </m.div>
        )}
        {phase.kind === 'needs-permission' && (
          <m.div role="alert" className="sk-float flex flex-col items-center gap-4 rounded-[18px] p-6" {...POP}>
            <p className="leading-relaxed">{uiText("O navegador precisa da sua permissão para abrir de novo a pasta")} <strong>{phase.folder}</strong>.
            </p>
            <div className="flex gap-2">
              <Button variant="primary" icon={<FolderOpen size={14} />} onClick={() => void reopenFolder()}>{uiText("Reabrir pasta")}</Button>
              <Button onClick={() => void switchToBrowserStorage()}>{uiText("Usar o navegador")}</Button>
              <Button onClick={showProjects}>{uiText("Meus projetos")}</Button>
            </div>
          </m.div>
        )}
      </div>
      <Toast />
    </div>
  );
}

/** Text this tab typed and could not send before the reload that ended here. */
function Leftover() {
  const session = readPlace<{ repo: string; member?: string }>('session');
  if (!session) return null;
  return <ChunkBoundary quiet><Suspense fallback={null}><SavedTexts repo={session.repo} member={session.member} /></Suspense></ChunkBoundary>;
}

/** A hosted workspace that cannot open (e.g. GitHub unavailable) still lets its owner leave it. */
function RemoteExits({ exits }: { exits: BootExits }) {
  const leave = (action: () => Promise<void>) => void action().then(() => location.assign(appUrl()), (error: unknown) => showToast(error instanceof Error ? error.message : String(error)));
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
