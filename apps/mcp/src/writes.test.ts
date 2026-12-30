import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listTrash, listVersions, restoreTrash } from '@strukt/workspace';
import { mergeText } from '@strukt/core';
import { cleanupDirs, connectClient, isErrorOf, openTestWorkspace, textOf } from './testing';

afterEach(cleanupDirs);

const PLAN = '# Plano\n\n- Protótipo: 10/03\n- Teste: 01/05\n\nEquipe: Ana.\n';

async function open() {
  const ws = await openTestWorkspace();
  const { client, close } = await connectClient(ws);
  const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
  const file = (path: string) => readFile(join(ws.archDir, path), 'utf8');
  const person = (path: string, text: string) => writeFile(join(ws.archDir, path), text);
  const revision = (result: unknown) => /revision: "?([0-9a-f]{12})/.exec(textOf(result))![1]!;
  return { ws, client, close, call, file, person, revision };
}

describe('mergeText', () => {
  it('keeps both changes that do not touch and refuses the ones that do', () => {
    expect(mergeText(PLAN, PLAN.replace('01/05', '15/06'), PLAN.replace('Ana', 'Ana e Bia'))).toBe(PLAN.replace('01/05', '15/06').replace('Ana', 'Ana e Bia'));
    expect(mergeText(PLAN, PLAN.replace('01/05', '15/06'), PLAN.replace('01/05', '20/07'))).toBeNull();
    expect(mergeText('a\n', 'a\nmeu\n', 'a\ndela\n')).toBeNull();
    expect(mergeText('a\nb\n', 'b\n', 'a\nb\nc\n')).toBe('b\nc\n');
  });
});

describe('writing a document a person also writes', () => {
  it('merges changes that do not touch and hands back the current text when they do', async () => {
    const { call, file, person, revision, close } = await open();
    await person('docs/notas.md', PLAN);
    const read = revision(await call('get_doc', { slug: 'notas' }));
    await person('docs/notas.md', PLAN.replace('Ana', 'Ana e Bia'));
    const merged = await call('write_doc', { slug: 'notas', markdown: PLAN.replace('01/05', '15/06'), revision: read });
    expect(isErrorOf(merged), textOf(merged)).toBe(false);
    expect(await file('docs/notas.md')).toBe(PLAN.replace('01/05', '15/06').replace('Ana', 'Ana e Bia'));

    const again = revision(await call('get_doc', { slug: 'notas' }));
    const theirs = (await file('docs/notas.md')).replace('10/03', '12/03');
    await person('docs/notas.md', theirs);
    const refused = await call('write_doc', { slug: 'notas', markdown: theirs.replace('12/03', '30/03'), revision: again });
    expect(isErrorOf(refused)).toBe(true);
    expect(textOf(refused)).toContain('12/03');
    expect(await file('docs/notas.md')).toBe(theirs);
    await close();
  });

  it('does not replace a text it never read', async () => {
    const { call, file, close } = await open();
    const refused = await call('write_doc', { slug: 'notas', title: 'Notas', markdown: 'novo' });
    expect(isErrorOf(refused)).toBe(true);
    expect(await file('docs/notas.md')).toBe('# Notas\n');
    await close();
  });

  it('keeps the title the person gave, with or without one in the write', async () => {
    const { ws, call, file, close } = await open();
    await call('get_doc', { slug: 'notas' });
    await call('write_doc', { slug: 'notas', markdown: '# 2\n' });
    await writeFile(join(ws.archDir, 'strukt.json'), (await file('strukt.json')).replace('"Notas"', '"Ata"'));
    const stale = await call('write_doc', { slug: 'notas', title: 'Notas', markdown: '# 3\n' });
    expect(textOf(stale)).toContain('O título continua "Ata"');
    expect(await file('strukt.json')).toContain('"Ata"');
    await call('write_doc', { slug: 'notas', title: 'Orçamento', markdown: '# 3\n' });
    expect(await file('strukt.json')).toContain('"Orçamento"');
    await close();
  });

  it('changes one passage, and refuses one that is missing or repeated', async () => {
    const { call, file, person, close } = await open();
    await person('docs/notas.md', PLAN);
    expect(isErrorOf(await call('edit_doc', { slug: 'notas', edits: [{ find: '01/05', replace: '15/06' }] }))).toBe(false);
    expect(await file('docs/notas.md')).toBe(PLAN.replace('01/05', '15/06'));
    for (const find of ['não existe', '- ']) {
      expect(isErrorOf(await call('edit_doc', { slug: 'notas', edits: [{ find: 'Ana', replace: 'Bia' }, { find, replace: 'x' }] }))).toBe(true);
    }
    expect(await file('docs/notas.md')).toBe(PLAN.replace('01/05', '15/06'));
    await close();
  });
});

describe('diagrams, deleting and planning', () => {
  it('refuses to overwrite a field the person changed after the read', async () => {
    const { call, file, person, close } = await open();
    await call('get_diagram', { diagram: 'a' });
    const theirs = (await file('diagrams/a.strukt.json')).replace('"id": "API"', '"id": "API",\n      "label": "Central"');
    await person('diagrams/a.strukt.json', theirs);
    const refused = await call('apply_ops', { diagram: 'a', ops: [{ op: 'update', id: 'API', set: { label: 'Gateway' } }], summary: 'x' });
    expect(isErrorOf(refused), textOf(refused)).toBe(true);
    expect(textOf(refused)).toContain('Central');
    expect(isErrorOf(await call('apply_ops', { diagram: 'a', ops: [{ op: 'add_node', id: 'Cache' }], summary: 'y' }))).toBe(false);
    expect(await file('diagrams/a.strukt.json')).toContain('Central');
    await close();
  });

  it('deletes into a trash the person can restore from', async () => {
    const { ws, call, file, close } = await open();
    for (const [kind, slug] of [['doc', 'notas'], ['diagram', 'a']]) expect(isErrorOf(await call('delete_item', { kind, slug }))).toBe(false);
    expect(await file('strukt.json')).not.toContain('notas');
    const entries = await listTrash(ws.adapter);
    expect(entries.map((entry) => entry.title).sort()).toEqual(['A', 'Notas']);
    for (const entry of entries) await restoreTrash(ws.adapter, entry.id);
    expect(await file('docs/notas.md')).toBe('# Notas\n');
    expect(await file('diagrams/a.strukt.json')).toContain('API');
    expect(await file('strukt.json')).toContain('notas');
    expect(await listTrash(ws.adapter)).toEqual([]);
    await close();
  });

  it('saves a planned state without touching the current diagram', async () => {
    const { ws, call, file, close } = await open();
    const before = await file('diagrams/a.strukt.json');
    const saved = await call('save_version', { diagram: 'a', message: 'Fila', stage: 'planejado', target: '2027-06-01', ops: [{ op: 'add_node', id: 'Fila' }] });
    expect(isErrorOf(saved), textOf(saved)).toBe(false);
    expect(await file('diagrams/a.strukt.json')).toBe(before);
    const [entry] = (await listVersions(ws.adapter, 'a')).entries;
    expect(await file(entry!.path)).toContain('Fila');
    await close();
  });

  it('says how to organize folders when an operation is wrong', async () => {
    const { call, close } = await open();
    const refused = await call('organize_workspace', { ops: [{ type: 'create_folder', name: 'Produto' }] });
    expect(textOf(refused)).toContain('"op":"create_folder"');
    await close();
  });
});
