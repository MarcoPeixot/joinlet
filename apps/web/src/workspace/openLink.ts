import { ITEM_LIST } from '@strukt/workspace';
import type { ItemKind, WorkspaceData } from '@strukt/workspace';

const KINDS: readonly string[] = ['diagram', 'doc', 'sketch'];

/** What a shared link carries so whoever opens it lands on the same item ("#open=diagram/api"); '' for the Overview. */
export function openFragment(kind: string, slug: string | null | undefined): string {
  return KINDS.includes(kind) && slug ? `#open=${kind}/${encodeURIComponent(slug)}` : '';
}

/** The item a link asks to open, only when this workspace has it: the fragment is untrusted. */
export function linkedItem(hash: string, data: WorkspaceData): { kind: ItemKind; slug: string } | null {
  const match = /^#open=(diagram|doc|sketch)\/([^/?#]+)$/.exec(hash);
  if (!match) return null;
  let slug: string;
  try { slug = decodeURIComponent(match[2]!); } catch { return null; }
  const kind = match[1] as ItemKind;
  return data.manifest[ITEM_LIST[kind]].some((item) => item.slug === slug) ? { kind, slug } : null;
}
