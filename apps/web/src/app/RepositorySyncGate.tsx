import { Suspense, useEffect, useState } from 'react';
import { ChunkBoundary } from '../ui/ChunkBoundary';
import { lazyWithRetry } from '../ui/lazyWithRetry';
import { useStore } from 'zustand';
import { requestAuthHeaders } from '../workspace/requestAuth';
import { keptCopies } from '../workspace/appWorkspace';

const RepositorySyncNotice = lazyWithRetry(() => import('./RepositorySyncNotice').then((m) => ({ default: m.RepositorySyncNotice })));

/** The notice is its own chunk, fetched only once there is a connected folder or repository to watch. */
export function RepositorySyncGate() {
  const [needed, setNeeded] = useState(() => new URLSearchParams(location.search).has('busy-port'));
  const kept = useStore(keptCopies, (s) => s.list.length > 0);
  useEffect(() => {
    if (needed) return;
    let active = true, timer: ReturnType<typeof setTimeout>;
    const look = async () => {
      const data = await fetch('/api/repositories', { headers: requestAuthHeaders() }).then((r) => (r.ok ? r.json() : null)).catch(() => null) as { connections?: unknown[] } | null;
      if (!active) return;
      if (data?.connections?.length) setNeeded(true);
      else timer = setTimeout(() => void look(), 5000);
    };
    void look();
    return () => { active = false; clearTimeout(timer); };
  }, [needed]);
  return needed || kept ? <ChunkBoundary><Suspense fallback={null}><RepositorySyncNotice /></Suspense></ChunkBoundary> : null;
}
