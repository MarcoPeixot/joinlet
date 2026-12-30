import { afterEach, expect, it, vi } from 'vitest';
import { COLLAB_WAITING_LOCK } from '../state/locks';
import { diagramStore } from '../state/appStore';
import { workspace } from '../workspace/appWorkspace';
import { syncCloudRepository } from './repositoryWatch';

afterEach(() => { vi.restoreAllMocks(); diagramStore.getState().setReadOnly(null); });

it('reads again with the Overview open, where the collaboration wait lock is never released', async () => {
  const reload = vi.spyOn(workspace, 'reload').mockResolvedValue([]);
  diagramStore.getState().setReadOnly(COLLAB_WAITING_LOCK);
  await syncCloudRepository([{ id: 'repo', phase: 'ready', updatedWorkspace: 'job-1' }]);
  expect(reload).toHaveBeenCalledWith({ keepEdits: true });
});
