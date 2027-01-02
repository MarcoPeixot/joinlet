import { TRASH_DAYS } from '@strukt/workspace';
import type { TrashEntry } from '@strukt/workspace';
import { useEffect, useState } from 'react';
import { uiText } from '../i18n';
import { showToast } from '../ui/uiStore';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';
import { useWorkspace, workspace } from '../workspace/appWorkspace';
import { ITEM_ICONS } from '../workspace/labels';

/** What an agent deleted, with a way back: the person's undo for `delete_item`. */
export default function AgentTrash() {
  const manifest = useWorkspace((s) => s.data?.manifest);
  const external = useWorkspace((s) => s.external);
  const source = useWorkspace((s) => s.source);
  const [entries, setEntries] = useState<TrashEntry[]>([]);
  const [confirming, setConfirming] = useState(false);
  const empty = () => {
    setConfirming(false);
    void workspace.emptyTrash().then(() => setEntries([]), () => showToast(uiText("Não foi possível esvaziar. Tente de novo.")));
  };
  useEffect(() => {
    let current = true;
    workspace.trash().then((found) => { if (current) setEntries(found); }, () => {});
    return () => { current = false; };
  }, [manifest, external, source]);
  if (!entries.length) return null;
  return (
    <section aria-label={uiText("Excluídos pelo agente")} className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2 px-2">
        <h2 className="text-meta font-medium text-muted">{uiText("Excluídos pelo agente")}</h2>
        <button type="button" className="text-meta font-medium text-muted hover:text-ink hover:underline" onClick={() => setConfirming(true)}>{uiText("Esvaziar")}</button>
      </div>
      <p className="px-2 text-meta text-muted">{uiText("Somem sozinhos depois de {0} dias. Na nuvem, se passarem de 25 MB, os mais antigos saem antes.", [TRASH_DAYS])}</p>
      {entries.map((entry) => {
        const Icon = ITEM_ICONS[entry.kind];
        return (
          <div key={entry.id} className="flex h-8 items-center gap-2 rounded-control pl-2 pr-1 text-muted">
            <Icon size={15} />
            <span className="min-w-0 flex-1 truncate">{entry.title}</span>
            <button type="button" aria-label={uiText("Restaurar {0}", [entry.title])} className="shrink-0 text-meta font-medium text-accent hover:underline"
              onClick={() => void workspace.restoreDeleted(entry.id).then((back) => { if (!back) showToast(uiText("Este item já voltou ou foi apagado de vez.")); }).catch(() => showToast(uiText("Não foi possível restaurar. Tente de novo.")))}>
              {uiText("Restaurar")}
            </button>
          </div>
        );
      })}
      <Modal open={confirming} onClose={() => setConfirming(false)} label={uiText("Esvaziar os excluídos pelo agente")} width={420} placement="top">
        <div className="flex flex-col gap-4 p-5">
          <p className="text-body text-ink">{uiText("O que está aqui é apagado de vez e não dá para restaurar.")}</p>
          <div className="flex justify-end gap-2">
            <Button onClick={() => setConfirming(false)}>{uiText("Cancelar")}</Button>
            <Button variant="danger" onClick={empty}>{uiText("Apagar de vez")}</Button>
          </div>
        </div>
      </Modal>
    </section>
  );
}
