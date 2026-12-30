import { Suspense } from 'react';
import { lazyWithRetry } from '../ui/lazyWithRetry';
import { appUrl } from '../ui/urls';
import { useState } from "react";
import { Cloud, GitBranch, LogOut } from "lucide-react";
import { Button } from "../ui/Button";
import { uiText } from "../i18n";
import { collaborationSession } from "../workspace/boot";
import { workspace } from "../workspace/appWorkspace";
import { prepareToLeave, returnToCloud, signOut } from "../workspace/remoteAccount";
import type { RemoteSession } from "../workspace/remote";

const AccountPassword = lazyWithRetry(() => import('../auth/AccountPassword').then(module => ({ default: module.AccountPassword })));
const AccountDeletion = lazyWithRetry(() => import('../auth/AccountDeletion').then(module => ({ default: module.AccountDeletion })));
const ConnectedAgents = lazyWithRetry(() => import('../auth/ConnectedAgents').then(module => ({ default: module.ConnectedAgents })));
const AccountProfile = lazyWithRetry(() => import('../auth/AccountProfile').then(module => ({ default: module.AccountProfile })));

export function CloudAccount() {
  const session = collaborationSession();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  if (session && session.mode === undefined) return <GithubSessionAccount session={session} />;
  if (session?.mode !== "cloud") return null;
  const leave = async () => {
    setBusy(true);
    setError(null);
    try {
      await workspace.flush();
      const response = await fetch("/api/remote/disconnect", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-strukt-csrf": session.csrf,
        },
        body: "{}",
      });
      if (!response.ok) throw Error(uiText("Não foi possível desconectar."));
      location.assign(appUrl());
    } catch (error) {
      setError(String((error as Error).message));
      setBusy(false);
    }
  };
  return (
    <div className="mb-6 rounded-panel border border-line bg-panel p-4">
      <div className="flex items-center gap-3">
        <Cloud size={20} className="text-accent" />
        <div className="flex-1">
          <p className="font-medium">Joinlet Cloud</p>
          <p className="text-caption text-muted">
            {uiText(
              session.owner
                ? "Seu workspace é salvo online. Suas chaves de IA são pessoais e criptografadas."
                : "Você está participando por um link compartilhado.",
            )}
          </p>
        </div>
        <Button
          disabled={busy}
          icon={<LogOut size={14} />}
          onClick={() => void leave()}
        >
          {uiText(session.owner ? "Sair da conta" : "Sair do workspace")}
        </Button>
      </div>
      {session.owner && <Suspense fallback={null}><AccountProfile csrf={session.csrf} /><AccountPassword csrf={session.csrf} /><ConnectedAgents /><AccountDeletion /></Suspense>}
      {error && (
        <p role="alert" className="mt-3 text-caption text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** A session editing a GitHub repository hides the account's Joinlet Cloud workspaces: say so and offer the way back. */
function GithubSessionAccount({ session }: { session: RemoteSession }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  if (session.owner === false || session.readOnly) return null;
  const leave = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await prepareToLeave();
      await action();
      location.assign(appUrl());
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
      setBusy(false);
    }
  };
  return (
    <div className="mb-6 rounded-panel border border-line bg-panel p-4">
      <div className="flex items-center gap-3">
        <GitBranch size={20} className="text-accent" />
        <div className="flex-1">
          <p className="break-all font-medium">GitHub: {session.repo}</p>
          <p className="text-caption text-muted">{uiText("Você está editando este repositório. Seus workspaces do Joinlet Cloud aparecem quando você volta.")}</p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button disabled={busy} icon={<Cloud size={14} />} onClick={() => void leave(() => returnToCloud(session.csrf, session.repo))}>{uiText("Voltar ao Joinlet Cloud")}</Button>
        <Button disabled={busy} icon={<LogOut size={14} />} onClick={() => void leave(() => signOut(session.csrf))}>{uiText("Sair da conta")}</Button>
      </div>
      {error && <p role="alert" className="mt-3 text-caption text-danger">{error}</p>}
      <Suspense fallback={null}><ConnectedAgents /><AccountDeletion /></Suspense>
    </div>
  );
}
