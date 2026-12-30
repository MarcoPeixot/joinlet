import { Download, GitBranch } from 'lucide-react';
import { ErrorText } from '../ui/ErrorText';
import { errorText } from '../i18n/errors';
import { useEffect, useState } from 'react';
import { fromServer, uiText } from '../i18n';
import { Button } from '../ui/Button';
import { Field, inputClass } from '../ui/controls';
import { Modal } from '../ui/Modal';
import { requestFit } from '../ui/uiStore';
import { workspace } from '../workspace/appWorkspace';

type Branches = { branches: string[]; current: string; upstream: string | null };

export function LocalGitBranches({ root, refresh, publishing }: { root: string; refresh(): Promise<void>; publishing: boolean }) {
  const [info, setInfo] = useState<Branches>();
  const [branch, setBranch] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [version, reload] = useState(0);
  useEffect(() => {
    if (!loaded) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`/api/git/branches?dir=${encodeURIComponent(root)}`, { signal: controller.signal });
        const body = await response.json();
        if (!response.ok) throw new Error(await fromServer(body.error));
        if (!controller.signal.aborted) { setInfo(body); setBranch(body.current); }
      } catch (cause) {
        if (!controller.signal.aborted) setError(errorText(cause));
      }
    })();
    return () => controller.abort();
  }, [root, loaded, version]);
  const update = async (action: 'switch' | 'pull') => {
    if (!info || busy || publishing) return;
    setError('');
    setBusy(true);
    try {
      await workspace.prepareSwitch();
      const response = await fetch('/api/git/worktree', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dir: root, current: info.current, action, branch: action === 'switch' ? branch : undefined }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(await fromServer(body.error));
      await workspace.reload();
      requestFit();
      await refresh();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      reload(value => value + 1);
      setBusy(false);
    }
  };
  return <div className="flex flex-col gap-2 border-t border-line pt-3">
    {!info && <Button variant="secondary" icon={<GitBranch size={14} />} onClick={() => { setError(''); setLoaded(true); reload(value => value + 1); }}>{uiText("Gerenciar branches locais")}</Button>}
    {info && <>
      <Field label={uiText("Branch local")}>
        <select className={`${inputClass} h-9`} value={branch} onChange={event => setBranch(event.target.value)}>
          {!info.current && <option value="">{uiText("HEAD destacado")}</option>}
          {info.branches.map(value => <option key={value}>{value}</option>)}
        </select>
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={busy || publishing || !branch || branch === info.current} onClick={() => void update('switch')}>{uiText("Trocar branch")}</Button>
        <Button variant="secondary" icon={<Download size={14} />} disabled={busy || publishing || !info.upstream} onClick={() => void update('pull')}>{uiText("Pull (fast-forward)")}</Button>
      </div>
      <p className="text-caption text-muted">{info.upstream ? uiText("Upstream: {0}", [info.upstream]) : uiText("A branch atual não tem upstream configurada.")}</p>
    </>}
    {error && <p role="alert" className="text-caption text-danger"><ErrorText text={error} /></p>}
    {busy && <Modal open onClose={() => {}} closeLabel={null} label={uiText("Atualizando branch…")}>
      <p className="p-4 text-body" role="status">{uiText("Atualizando branch…")}</p>
    </Modal>}
  </div>;
}
