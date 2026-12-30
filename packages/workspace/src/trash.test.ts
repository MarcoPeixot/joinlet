import { describe, expect, it } from 'vitest';
import { createMemoryAdapter, writeFiles } from './storage';
import { listTrash, putInTrash } from './trash';
import { loadWorkspace, newWorkspace, workspaceFiles } from './workspace';

async function withDoc(text: string) {
  const adapter = createMemoryAdapter();
  const data = newWorkspace('t');
  data.manifest.docs.push({ slug: 'ata', title: 'Ata' });
  data.docs.ata = text;
  await writeFiles(adapter, workspaceFiles(data));
  return { adapter, data: (await loadWorkspace(adapter))!.data };
}

describe('trash', () => {
  it('keeps every entry of the last 30 days, however many, and writes its own .gitignore', async () => {
    const { adapter, data } = await withDoc('x');
    for (let i = 0; i < 25; i++) await putInTrash(adapter, data, { id: `id-${i}`, kind: 'doc', slug: 'ata', deletedAt: new Date().toISOString() });
    expect(await listTrash(adapter)).toHaveLength(25);
    expect(await adapter.read('.joinlet-trash/.gitignore')).toBe('*\n');
  });

  it('takes the text an open editor holds when the file could not', async () => {
    const { adapter, data } = await withDoc('old');
    await putInTrash(adapter, data, { id: 'a', kind: 'doc', slug: 'ata', deletedAt: new Date().toISOString() }, { 'docs/ata.md': 'typed' });
    expect(await adapter.read('.joinlet-trash/a/docs/ata.md')).toBe('typed');
  });
});
