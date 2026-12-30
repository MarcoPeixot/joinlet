import type { TrashEntry } from '@strukt/workspace';
import { useEffect, useState } from 'react';
import { uiText } from '../i18n';
import { showToast } from '../ui/uiStore';
import { useWorkspace, workspace } from '../workspace/appWorkspace';
import { ITEM_ICONS } from '../workspace/labels';

/** What an agent deleted, with a way back: the person's undo for `delete_item`. */
export default function AgentTrash() {
  const manifest = useWorkspace((s) => s.data?.manifest);
  const external = useWorkspace((s) => s.external);
  const source = useWorkspace((s) => s.source);
  const [entries, setEntries] = useState<TrashEntry[]>([]);
  useEffect(() => {
    let current = true;
    workspace.trash().then((found) => { if (current) setEntries(found); }, () => {});
    return () => { current = false; };
  }, [manifest, external, source]);
  if (!entries.length) return null;
  return (
    <section aria-label={uiText("Excluídos pelo agente")} className="flex flex-col gap-1">
      <h2 className="px-2 text-meta font-medium text-muted">{uiText("Excluídos pelo agente")}</h2>
      {entries.map((entry) => {
        const Icon = ITEM_ICONS[entry.kind];
        return (
          <div key={entry.id} className="flex h-8 items-center gap-2 rounded-control pl-2 pr-1 text-muted">
            <Icon size={15} />
            <span className="min-w-0 flex-1 truncate">{entry.title}</span>
            <button type="button" aria-label={uiText("Restaurar {0}", [entry.title])} className="shrink-0 text-meta font-medium text-accent hover:underline"
              onClick={() => void workspace.restoreDeleted(entry.id).catch(() => showToast(uiText("Não foi possível restaurar. Tente de novo.")))}>
              {uiText("Restaurar")}
            </button>
          </div>
        );
      })}
    </section>
  );
}
