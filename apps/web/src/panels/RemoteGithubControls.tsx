import { GitBranch, GitPullRequest, RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { renderMarkdown, useMarkdownReady } from '../docs/markdown';
import { systemMessage, uiText } from '../i18n';
import { Button } from '../ui/Button';
import { Field, inputClass } from '../ui/controls';
import { Modal } from '../ui/Modal';
import { workspace } from '../workspace/appWorkspace';
import type { RemoteSession } from '../workspace/remote';

type Repositories = { configured: boolean; webSession: boolean; authorized: boolean; repos: string[]; installUrl: string | null; canOpenCloud: boolean };
type Review = { pull: { url: string; number: number; title: string; draft: boolean; branch: string; base: string } | null; markdown: string | null };

async function request<T>(path: string, signal?: AbortSignal, post?: { csrf: string; body: object }): Promise<T> {
  const response = await fetch(`/api/github/${path}`, post ? {
    signal, method: 'POST', headers: { 'content-type': 'application/json', 'x-strukt-csrf': post.csrf }, body: JSON.stringify(post.body),
  } : { signal });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) throw new Error(body?.error ?? uiText("Falha ao acessar o GitHub."));
  return body as T;
}

export function RemoteGithubControls({ session }: { session: RemoteSession }) {
  const current = session.mode === 'cloud' ? null : session.repo;
  const [repositories, setRepositories] = useState<Repositories>();
  const [selected, setSelected] = useState('');
  const [review, setReview] = useState<Review>();
  const [diff, setDiff] = useState(false);
  const [version, refresh] = useState(0);
  const [repoError, setRepoError] = useState('');
  const [reviewError, setReviewError] = useState('');
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const ready = useMarkdownReady();
  const markdown = useMemo(() => review?.markdown ? renderMarkdown(review.markdown) : '', [review?.markdown, ready]);
  const reviewPath = `review?repo=${encodeURIComponent(current ?? '')}`;
  useEffect(() => {
    if (session.owner === false) return;
    const controller = new AbortController();
    setRepoError('');
    void request<Repositories>('repositories', controller.signal)
      .then(value => { if (!controller.signal.aborted) setRepositories(value); })
      .catch(error => { if (!controller.signal.aborted) setRepoError(systemMessage(error.message)); });
    return () => controller.abort();
  }, [session.owner, version]);
  useEffect(() => {
    if (!current) return;
    const controller = new AbortController();
    setReviewError('');
    void request<Review>(`${reviewPath}${diff ? '&diff=1' : ''}`, controller.signal)
      .then(value => { if (!controller.signal.aborted) setReview(value); })
      .catch(error => { if (!controller.signal.aborted) setReviewError(systemMessage(error.message)); });
    return () => controller.abort();
  }, [current, reviewPath, diff, version]);
  if (session.owner === false || session.readOnly) return <p className="text-muted">{uiText("Entre no seu workspace para conectar um repositório GitHub.")}</p>;

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setActionError('');
    setNotice('');
    try { await action(); }
    catch (error) { setActionError(systemMessage(error instanceof Error ? error.message : String(error))); }
    finally { setBusy(false); }
  };
  const prepare = async () => {
    await workspace.prepareSwitch();
    const { hasUnacknowledgedCollaborationEdits } = await import('../workspace/collaboration');
    if (hasUnacknowledgedCollaborationEdits()) throw new Error(uiText("Aguarde a sincronização das edições antes de trocar de workspace."));
  };
  const select = (repo: string | null) => run(async () => {
    await prepare();
    await request('select', undefined, { csrf: session.csrf, body: { current, repo } });
    window.location.reload();
  });
  const authorize = () => run(async () => {
    await prepare();
    const { url } = await request<{ url: string }>('authorize', undefined, { csrf: session.csrf, body: {} });
    window.location.assign(url);
  });
  const sync = () => refresh(value => value + 1);
  return <div className="flex flex-col gap-4">
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold"><GitBranch size={14} />{current ?? 'Joinlet Cloud'}</h2>
        <Button variant="secondary" disabled={busy} onClick={sync} icon={<RefreshCw size={13} />}>{uiText("Atualizar")}</Button>
      </div>
      {repoError && <p role="alert" className="text-danger">{repoError}</p>}
      {!repositories && !repoError && <p role="status" className="text-muted">{uiText("Carregando repositórios…")}</p>}
      {repositories?.configured === false && <p className="text-muted">{uiText("A integração GitHub está desativada nesta instalação.")}</p>}
      {repositories?.configured && !repositories.webSession && <Button variant="secondary" disabled={busy} onClick={() => void run(async () => {
        await prepare();
        window.location.assign('/auth/login');
      })}>{uiText("Entre com GitHub para escolher outro repositório")}</Button>}
      {((repositories?.configured && repositories.webSession && !repositories.authorized) || repoError) && <Button variant="secondary" disabled={busy} onClick={() => void authorize()}>{uiText("Autorizar GitHub")}</Button>}
      {repositories?.authorized && <>
        {repositories.repos.length ? <form className="flex flex-col gap-2" onSubmit={event => { event.preventDefault(); if (selected && selected !== current) void select(selected); }}>
          <Field label={uiText("Repositório GitHub")}>
            <select className={`${inputClass} h-9`} value={selected} onChange={event => setSelected(event.target.value)}>
              <option value="" disabled>{uiText("Selecione um repositório")}</option>
              {repositories.repos.map(repo => <option key={repo} value={repo}>{repo}</option>)}
            </select>
          </Field>
          <Button type="submit" variant="primary" disabled={busy || !selected || selected === current}>{current ? uiText("Trocar repositório") : uiText("Conectar repositório")}</Button>
        </form> : <p className="text-muted">{uiText("Nenhum repositório com permissão de escrita foi encontrado.")}</p>}
        {repositories.installUrl && <a href={repositories.installUrl} target="_blank" rel="noreferrer" className="text-accent hover:underline">{uiText("Gerenciar acesso aos repositórios no GitHub")}</a>}
        {current && repositories.canOpenCloud && <Button variant="secondary" disabled={busy} onClick={() => void select(null)}>{uiText("Voltar ao Joinlet Cloud")}</Button>}
      </>}
      {actionError && <p role="alert" className="text-danger">{actionError}</p>}
    </section>
    {current && <section className="flex flex-col gap-2 border-t border-line pt-3">
      <h2 className="flex items-center gap-2 font-semibold"><GitPullRequest size={14} />Pull request</h2>
      {reviewError && <p role="alert" className="text-danger">{reviewError}</p>}
      {!review && !reviewError && <p role="status" className="text-muted">{diff ? uiText("Calculando o diff…") : uiText("Consultando…")}</p>}
      {review?.pull && <>
        <a href={review.pull.url} target="_blank" rel="noreferrer" className="break-words text-accent hover:underline">#{review.pull.number} {review.pull.title}</a>
        <p className="text-caption text-muted">{review.pull.draft ? uiText("Rascunho") : uiText("PR aberto")}</p>
        <p className="break-all font-mono text-caption text-muted">{review.pull.branch} → {review.pull.base}</p>
        <Button variant="secondary" aria-expanded={diff} onClick={() => setDiff(value => !value)}>{diff ? uiText("Ocultar diff") : uiText("Ver diff semântico")}</Button>
        {diff && !markdown && !reviewError && <p role="status" className="text-muted">{uiText("Calculando o diff…")}</p>}
        {diff && markdown && <article className="sk-markdown max-h-80 overflow-y-auto rounded-control border border-line p-3" dangerouslySetInnerHTML={{ __html: markdown }} />}
      </>}
      {(review?.pull === null || (reviewError && !review?.pull)) && <>
        {review?.pull === null && <p className="text-muted">{uiText("As alterações no repositório abrem um PR automaticamente.")}</p>}
        <Button variant="secondary" disabled={busy} onClick={() => void run(async () => {
          const result = await request<{ url: string | null }>('review', undefined, { csrf: session.csrf, body: { repo: current } });
          if (!result.url) setNotice(uiText("Não há mudanças pendentes para abrir um PR."));
          sync();
        })}>{uiText("Tentar abrir PR")}</Button>
      </>}
      {notice && <p role="status" className="text-muted">{notice}</p>}
    </section>}
    {current && <Button variant="secondary" disabled={busy} onClick={() => void run(async () => {
      await prepare();
      const response = await fetch('/api/remote/disconnect', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-strukt-csrf': session.csrf }, body: '{}',
      });
      if (!response.ok) throw new Error(uiText("Não foi possível desconectar o Joinlet remoto."));
      window.location.reload();
    })}>{uiText("Desconectar")}</Button>}
    {busy && <Modal open onClose={() => {}} closeLabel={null} label={uiText("Aguarde…")}>
      <p className="p-4 text-body" role="status">{uiText("Aguarde…")}</p>
    </Modal>}
  </div>;
}
