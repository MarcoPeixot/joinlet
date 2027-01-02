import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { StorageConflict, listTrash, listVersions, restoreTrash } from '@strukt/workspace';
import { mergeText } from '@strukt/core';
import { MAX_READ_BYTES, baseOf, readBytes, remember, revisionOf } from './reads';
import { cleanupDirs, connectClient, isErrorOf, manifestOf, openTestWorkspace, textOf } from './testing';
import type { McpWorkspace } from './workspace';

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

  it('never writes a paragraph twice when both moved it', () => {
    const base = 'um\n\ndois\n\ntrês\n';
    for (const [mine, theirs] of [['dois\n\num\n\ntrês\n', 'dois\n\ntrês\n\num\n'], ['um\n\ntrês\n\ndois\n', 'dois\n\num\n\ntrês\n']]) {
      const merged = mergeText(base, mine!, theirs!);
      for (const word of ['um', 'dois', 'três']) expect(merged === null || merged.split(word).length === 2, `${word} em ${JSON.stringify(merged)}`).toBe(true);
    }
  });

  it('merges a 300 KB document, a table and a renumbered list', () => {
    const big = Array.from({ length: 6000 }, (_, i) => `Linha ${i} `.padEnd(50, 'x')).join('\n');
    const a = big.replace('Linha 10 ', 'Linha dez '), b = big.replace('Linha 5990 ', 'Linha final ');
    expect(mergeText(big, a, b)).toBe(a.replace('Linha 5990 ', 'Linha final '));
    const table = '| a | b |\n|---|---|\n| 1 | x |\n| 2 | y |\n| 3 | z |\n';
    expect(mergeText(table, table.replace('x', 'X'), table.replace('z', 'Z'))).toBe(table.replace('x', 'X').replace('z', 'Z'));
    const list = '1. um\n2. dois\n3. três\n4. quatro\n';
    expect(mergeText(list, '1. zero\n2. um\n3. dois\n4. três\n5. quatro\n', list.replace('quatro', 'QUATRO'))).toBeNull();
    expect(mergeText(list, list.replace('um', 'UM'), list.replace('quatro', 'QUATRO'))).toBe(list.replace('um', 'UM').replace('quatro', 'QUATRO'));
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
    const { ws, call, file, close, revision } = await open();
    let read = revision(await call('get_doc', { slug: 'notas' }));
    read = revision(await call('write_doc', { slug: 'notas', markdown: '# 2\n', revision: read }));
    await writeFile(join(ws.archDir, 'strukt.json'), (await file('strukt.json')).replace('"Notas"', '"Ata"'));
    const stale = await call('write_doc', { slug: 'notas', title: 'Notas', markdown: '# 3\n', revision: read });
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

describe('a person writes in the middle of an agent\'s call', () => {
  /** Runs `change` once, in the middle of a call: right after it reads `path`, or after it lists the trash when there is none. */
  const during = (ws: McpWorkspace, path: string | undefined, change: () => Promise<unknown>) => {
    const step = path === undefined ? 'trashFiles' : 'read';
    const real = ws.adapter[step] as (asked?: string) => Promise<never>;
    ws.adapter[step] = async (asked?: string) => {
      const found = await real(asked);
      if (asked === path) {
        ws.adapter[step] = real;
        await change();
      }
      return found;
    };
  };
  const slugs = (manifest: string) => (JSON.parse(manifest) as { docs: { slug: string }[] }).docs.map((doc) => doc.slug);

  it.each([
    ['the list had just been read', 'strukt.json', false],
    ['the agent was about to write', 'context/ARCHITECTURE.md', false],
    ['another call of the agent read it meanwhile', undefined, true],
  ])('a new item stays on the list: %s', async (_when, path, another) => {
    const { ws, call, file, person, close } = await open();
    const create = async () => {
      await person('docs/ata.md', '# Ata\n');
      await person('strukt.json', manifestOf('Loja', [{ slug: 'a', title: 'A' }], [{ slug: 'notas', title: 'Notas' }, { slug: 'ata', title: 'Ata' }]));
      if (another) await call('list_diagrams');
    };
    during(ws, path, create);
    const written = await call('write_doc', { title: 'Plano', markdown: PLAN });
    expect(isErrorOf(written), textOf(written)).toBe(false);
    expect(slugs(await file('strukt.json'))).toEqual(['notas', 'ata', 'plano']);

    // A tool that is not repeated is refused, and leaves everything as the person wrote it.
    await call('delete_item', { kind: 'doc', slug: 'ata' });
    during(ws, path, create);
    expect(textOf(await call('create_diagram', { title: 'B', ops: [{ op: 'add_node', id: 'X' }] }))).toContain('strukt.json changed');
    expect(slugs(await file('strukt.json'))).toEqual(['notas', 'ata']);
    await close();
  });

  it.each(['docs/notas.md', 'context/ARCHITECTURE.md'])('what they type in the same document is merged: after %s is read', async (path) => {
    const { ws, call, file, person, revision, close } = await open();
    await person('docs/notas.md', PLAN);
    const read = revision(await call('get_doc', { slug: 'notas' }));
    during(ws, path, () => person('docs/notas.md', PLAN.replace('Ana', 'Ana e Bia')));
    const merged = await call('write_doc', { slug: 'notas', markdown: PLAN.replace('01/05', '15/06'), revision: read });
    expect(isErrorOf(merged), textOf(merged)).toBe(false);
    expect(await file('docs/notas.md')).toBe(PLAN.replace('01/05', '15/06').replace('Ana', 'Ana e Bia'));
    await close();
  });
});

describe('what counts as read', () => {
  it('sends the merged text, so the revision it hands out stands only for what was received', async () => {
    const { call, file, person, revision, close } = await open();
    await person('docs/notas.md', PLAN);
    const read = revision(await call('get_doc', { slug: 'notas' }));
    await person('docs/notas.md', PLAN.replace('Ana', 'Ana e Bia'));
    const merged = await call('write_doc', { slug: 'notas', markdown: PLAN.replace('01/05', '15/06'), revision: read });
    expect(textOf(merged)).toContain('Ana e Bia');
    expect(revision(merged)).toBe(revisionOf(await file('docs/notas.md')));
    await close();
  });

  it('refuses the same request again after refusing it, and a write with no revision even after a read', async () => {
    const { call, file, person, revision, close } = await open();
    await person('docs/notas.md', PLAN);
    const read = revision(await call('get_doc', { slug: 'notas' }));
    const theirs = PLAN.replace('01/05', '20/07');
    await person('docs/notas.md', theirs);
    for (const args of [{ revision: read }, {}]) for (let attempt = 0; attempt < 2; attempt++) {
      const refused = await call('write_doc', { slug: 'notas', markdown: PLAN.replace('01/05', '15/06'), ...args });
      expect(isErrorOf(refused)).toBe(true);
      expect(textOf(refused)).toContain('revision');
    }
    expect(await file('docs/notas.md')).toBe(theirs);
    await close();
  });

  it('gives apply_ops no revision for a result that holds a change the agent has not seen', async () => {
    const { call, file, person, revision, close } = await open();
    const read = revision(await call('get_diagram', { diagram: 'a' }));
    const source = JSON.parse(await file('diagrams/a.strukt.json')) as { nodes: { id: string; label?: string }[] };
    source.nodes.find((node) => node.id === 'API')!.label = 'Nome da pessoa';
    await person('diagrams/a.strukt.json', `${JSON.stringify(source, null, 2)}\n`);
    const added = await call('apply_ops', { diagram: 'a', ops: [{ op: 'add_node', id: 'Cache' }], summary: 'Cache.', revision: read });
    expect(isErrorOf(added), textOf(added)).toBe(false);
    expect(textOf(added)).not.toContain('revision:');
    const blind = await call('apply_ops', { diagram: 'a', ops: [{ op: 'update', id: 'API', set: { label: 'Do agente' } }], summary: 'x' });
    expect(isErrorOf(blind)).toBe(true);
    expect(await file('diagrams/a.strukt.json')).toContain('Nome da pessoa');
    await close();
  });

  it('keeps one memory limit for the whole server, apart by account and workspace', () => {
    const at = (scope: string) => ({ root: 'r', archDir: 'd', scope }) as never;
    const first = remember(at('1:a'), 'doc:x', 'um', 'x');
    expect(baseOf(at('2:a'), 'doc:x', first)).toBeUndefined();
    for (let i = 0; i < 40; i++) remember(at('1:a'), `doc:${i}`, `${i}`.padEnd(1_000_000, 'x'), 'x');
    expect(readBytes()).toBeLessThanOrEqual(MAX_READ_BYTES);
    expect(baseOf(at('1:a'), 'doc:x', first)).toBeUndefined();
  });

  it('does not give a new item the name of one in the trash', async () => {
    const { ws, call, close } = await open();
    await call('delete_item', { kind: 'doc', slug: 'notas' });
    expect(textOf(await call('write_doc', { title: 'Notas', markdown: 'novo' }))).toContain('"notas-2"');
    await call('delete_item', { kind: 'diagram', slug: 'a' });
    expect(textOf(await call('create_diagram', { title: 'A', ops: [{ op: 'add_node', id: 'N' }] }))).toContain('"a-2"');
    expect((await listTrash(ws.adapter)).map((entry) => entry.slug).sort()).toEqual(['a', 'notas']);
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

  it('keeps no trash where the history already keeps what is deleted', async () => {
    const { ws, call, close } = await open();
    ws.adapter = Object.assign(Object.create(ws.adapter), ws.adapter, { trash: false as const });
    expect(textOf(await call('delete_item', { kind: 'doc', slug: 'notas' }))).toContain('histórico do Git');
    expect(await listTrash(ws.adapter)).toEqual([]);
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

  it('a deletion that was refused leaves no copy in the trash, and one that went through keeps it', async () => {
    const { ws, call, file, close } = await open();
    const batch = ws.adapter.batch!;
    let refusals = Infinity;
    ws.adapter.batch = async (changes) => {
      if (refusals-- > 0) throw new StorageConflict('Another Joinlet process is writing this repository.');
      await batch(changes);
    };
    expect(isErrorOf(await call('delete_item', { kind: 'doc', slug: 'notas' }))).toBe(true);
    expect(await file('strukt.json')).toContain('notas');
    expect(await listTrash(ws.adapter)).toEqual([]);
    // Refused once, done on the next try.
    refusals = 1;
    expect(isErrorOf(await call('delete_item', { kind: 'doc', slug: 'notas' }))).toBe(false);
    expect((await listTrash(ws.adapter)).map((entry) => entry.slug)).toEqual(['notas']);
    // Deleted, and then something else failed: the copy is the only one left.
    ws.onSaved = async () => { throw Error('later'); };
    expect(isErrorOf(await call('delete_item', { kind: 'diagram', slug: 'a' }))).toBe(true);
    expect(await file('strukt.json')).not.toContain('"a"');
    expect((await listTrash(ws.adapter)).map((entry) => entry.slug).sort()).toEqual(['a', 'notas']);
    await close();
  });

  it('a copy that may be the only one stays, and the agent hears of the refusal whatever happens to the copy', async () => {
    const { ws, call, file, person, close } = await open();
    const { batch, remove } = ws.adapter, refusal = 'Another Joinlet process is writing this repository.';
    let refusals = Infinity;
    ws.adapter.batch = async (changes) => {
      if (refusals-- > 0) throw new StorageConflict(refusal);
      await batch!(changes);
    };
    ws.adapter.remove = async (path) => { if (path.startsWith('.joinlet-trash/')) throw Error('disk'); await remove(path); };
    expect(textOf(await call('delete_item', { kind: 'doc', slug: 'notas' }))).toBe(refusal);
    // A conflict is still tried again.
    refusals = 1;
    expect(isErrorOf(await call('delete_item', { kind: 'doc', slug: 'notas' }))).toBe(false);
    ws.adapter.remove = remove;
    // Deleted, and before something else failed someone made another one with its name.
    const list = await file('strukt.json'), text = await file('diagrams/a.strukt.json'), had = (await listTrash(ws.adapter)).length;
    ws.onSaved = async () => { await person('strukt.json', list); await person('diagrams/a.strukt.json', '{"version":1,"nodes":[]}'); throw Error('later'); };
    expect(textOf(await call('delete_item', { kind: 'diagram', slug: 'a' }))).toBe('later');
    const [copy, ...others] = await listTrash(ws.adapter);
    expect(others).toHaveLength(had);
    expect(await ws.adapter.read(`.joinlet-trash/${copy!.id}/diagrams/a.strukt.json`)).toBe(text);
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
