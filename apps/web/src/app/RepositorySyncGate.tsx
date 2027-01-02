import { Suspense, useEffect, useState } from 'react';
import { ChunkBoundary } from '../ui/ChunkBoundary';
import { lazyWithRetry } from '../ui/lazyWithRetry';
import { useStore } from 'zustand';
import { requestAuthHeaders } from '../workspace/requestAuth';
import { keptCopies, useWorkspace } from '../workspace/appWorkspace';
import { collaborationSession } from '../workspace/boot';

const RepositorySyncNotice = lazyWithRetry(() => import('./RepositorySyncNotice').then((m) => ({ default: m.RepositorySyncNotice })));

// Through the bridge: a lazy entry of its own would split the first load into one more file.
const KeptTextNotice = lazyWithRetry(() => import('./CollaborationBridge').then((m) => ({ default: m.KeptTextNotice })));

/** The notice is its own chunk, fetched only once there is a connected folder or repository to watch. */
export function RepositorySyncGate() {
  const [needed, setNeeded] = useState(() => new URLSearchParams(location.search).has('busy-port'));
  const kept = useStore(keptCopies, (s) => s.list.length > 0);
  const root = useWorkspace((s) => s.source?.label)?.replace(/\/\.arch$/, '');
  // Read where `keepText` writes, when the workspace opens: importing its store would cost the first load a file.
  let refused = false;
  try { refused = !!root && Object.keys(localStorage).some((key) => key.startsWith('joinlet:refused:') && localStorage.getItem(key)?.includes(`"repo":${JSON.stringify(root)},`)); } catch { /* A browser that blocks its storage keeps none. */ }
  useEffect(() => {
    if (needed) return;
    let active = true, timer: ReturnType<typeof setTimeout>;
    const look = async () => {
      const data = await fetch('/api/repositories', { headers: requestAuthHeaders(), signal: AbortSignal.timeout(20_000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null) as { connections?: unknown[] } | null;
      if (!active) return;
      if (data?.connections?.length) setNeeded(true);
      else timer = setTimeout(() => void look(), 5000);
    };
    void look();
    return () => { active = false; clearTimeout(timer); };
  }, [needed]);
  return <>
    {(needed || kept) && <ChunkBoundary><Suspense fallback={null}><RepositorySyncNotice /></Suspense></ChunkBoundary>}
    {/* A shared session shows its own. */}
    {refused && !collaborationSession() && <ChunkBoundary><Suspense fallback={null}><KeptTextNotice repo={root} /></Suspense></ChunkBoundary>}
  </>;
}
