import { useEffect, useState } from 'react';
import { loadIcon, peekIcon, untilDrawn } from './registry';
import type { IconDef } from './registry';

/** undefined = loading, null = unknown name, false = its file did not download (yet). */
export function useIcon(name: string | undefined): IconDef | null | undefined | false {
  const [failed, settle] = useState<{ name?: string }>({});
  const cached = name ? peekIcon(name) : null;
  useEffect(() => {
    if (!name || cached !== undefined) return;
    return untilDrawn(() => loadIcon(name), () => settle({}), () => settle({ name }));
  }, [name, cached]);
  return cached === undefined && failed.name === name ? false : cached;
}
