import { applyOps, emptyModel } from '@strukt/core';
import type { DiagramOp } from '@strukt/core';
import { addItem, connectCards, createMemoryAdapter, loadWorkspace, moveItem, newWorkspace, reconcileBoard, removeItem, restoreItem, snapshotItem, workspaceFiles } from '@strukt/workspace';
import type { ItemKind, WorkspaceData } from '@strukt/workspace';
import { describe, expect, it } from 'vitest';
import { join, meet, together } from './join';

const diagram = (ids: string[], connections: [string, string][] = []) =>
  JSON.stringify({ version: 1, nodes: ids.map((id) => ({ id })), connections: connections.map(([from, to]) => ({ from, to })) }, null, 2) + '\n';

describe('join', () => {
  it('never merges a sketch by lines', () => {
    expect(join('sketches/a.excalidraw', '{\n1,\n\n2\n}', '{\n9,\n\n2\n}', '{\n1,\n\n8\n}', 'folder')).toEqual({ text: '{\n1,\n\n8\n}', conflict: true, whole: true });
  });
  it('drops from a diagram only what clashes with what is stored', () => {
    const base = diagram(['API', 'Fila']);
    const merged = join('diagrams/a.strukt.json', base, diagram(['API', 'Minha']), diagram(['API', 'Fila', 'Um', 'Dois'], [['API', 'Fila']]), 'folder');
    expect(merged.conflict).toBe(true);
    for (const kept of ['Fila', 'Minha', 'Um', 'Dois', '"from"']) expect(merged.text).toContain(kept);
  });
});

describe('what a reload puts on screen', () => {
  it('sets aside what another program wrote in an item deleted here meanwhile', () => {
    const path = 'docs/a.md', read = (disk: string, shared = false) =>
      meet({ before: { [path]: 'Antes' }, now: {}, disk: { [path]: disk }, storedBefore: new Map(), stored: new Map(), rooms: [], shared, prefer: 'cloud' });
    expect(read('Escrito lá')).toEqual({ files: {}, aside: [[path, 'Escrito lá']], changed: [path], kept: true });
    // Nobody wrote in it, or the host is the one who checks the deletion.
    for (const { aside } of [read('Antes'), read('Escrito lá', true)]) expect(aside).toEqual([]);
  });
});

const base = 'Intro\n\nOne two three four five.\n';
const merge = (mine: string, stored: string, path = 'docs/a.md') => join(path, base, base.replace(/One.*\./, mine), base.replace(/One.*\./, stored), 'cloud');
const line = (text: string) => ({ text: `Intro\n\n${text}\n`, conflict: false });

describe('join on one paragraph of a document', () => {
  it('merges words changed apart', () => {
    expect(merge('One two three four five. Typed.', 'ONE two three four five.')).toEqual(line('ONE two three four five. Typed.'));
    expect(merge('One two three four six.', 'One 2 three four five.')).toEqual(line('One 2 three four six.'));
  });

  it('keeps both when both only added at the same place', () => {
    expect(merge('One two three four five. Mine.', 'One two three four five. Theirs.')).toEqual(line('One two three four five. Theirs. Mine.'));
  });

  it('still asks when both changed or removed the same words', () => {
    expect(merge('One 2 three four five.', 'One dois three four five.').conflict).toBe(true);
    expect(merge('One four five.', 'One two THREE four five.').conflict).toBe(true);
  });

  it('leaves other files to the line merge', () => {
    expect(merge('One two three four five. Typed.', 'ONE two three four five.', 'sketches/a.txt').conflict).toBe(true);
  });
});

/** A diagram drawn with `ops`. */
const drawn = (...ops: DiagramOp[]) => {
  const result = applyOps(emptyModel(), ops);
  if (!result.ok) throw new Error(result.error.message);
  return { model: result.model, layout: { nodes: Object.fromEntries(result.model.order.map((id, n) => [id, { x: n * 200, y: 0, w: 160, h: 60 }])), edges: {} } };
};
const sketch = (...ids: string[]) => JSON.stringify({ type: 'excalidraw', version: 2, elements: ids.map((id) => ({ id, version: 1 })), appState: {}, files: {} });
/** One item of each kind, in a folder, with a card connected to the other's, and what a diagram has besides its drawing. */
const opened = (() => {
  let data = newWorkspace('Duas abas', { title: 'Fica', snapshot: drawn({ op: 'add_node', id: 'API' }) });
  data = addItem(data, 'diagram', 'Mapa', drawn({ op: 'add_node', id: 'API' })).data;
  data = addItem(data, 'doc', 'Notas', 'Antes\n').data;
  data = addItem(data, 'sketch', 'Rascunho', sketch('antes')).data;
  for (const [kind, slug] of [['diagram', 'mapa'], ['doc', 'notas'], ['sketch', 'rascunho']] as const) {
    data = { ...data, manifest: moveItem(data.manifest, kind, slug, 'Pasta') };
    data = { ...data, board: connectCards(reconcileBoard(data.board, data.manifest), `seta-${slug}`, 'diagram:fica', `${kind}:${slug}`) };
  }
  const concern = (id: string, diagram: string) => ({ id, diagram, message: id, status: 'open' as const, createdAt: '2027-01-01T00:00:00.000Z' });
  return { ...data, concerns: [concern('dele', 'mapa'), concern('outro', 'fica')], evidence: { mapa: { API: [{ path: 'src/api.ts' }] } }, flows: { mapa: [{ id: 'f', title: 'Pedido', steps: [] }] } } as WorkspaceData;
})();
const write: Record<ItemKind, [slug: string, write: (data: WorkspaceData) => WorkspaceData]> = {
  diagram: ['mapa', (data) => ({ ...data, diagrams: { ...data.diagrams, mapa: drawn({ op: 'add_node', id: 'API' }, { op: 'add_node', id: 'Novo' }) } })],
  doc: ['notas', (data) => ({ ...data, docs: { ...data.docs, notas: 'Antes\n\nNovo\n' } })],
  sketch: ['rascunho', (data) => ({ ...data, sketches: { ...data.sketches, rascunho: sketch('antes', 'Novo') } })],
};
const byId = <T extends { id: string }>(list: readonly T[]) => [...list].sort((a, b) => a.id.localeCompare(b.id));
/** Every file, with the arrows of the Overview and the concerns in one order: theirs means nothing. */
const filed = (data: WorkspaceData) => workspaceFiles({ ...data, board: { ...data.board, connections: byId(data.board.connections) }, concerns: byId(data.concerns ?? []) });
const texts = (data: WorkspaceData) => new Map<string, string | null>(Object.entries(workspaceFiles(data)));
/** What a tab that shows `screen` saves over what another `stored`, when both had opened `base`. */
const saveOver = async (base: WorkspaceData, screen: WorkspaceData, stored: Map<string, string | null>, deleted = base) => {
  const [seen, mine] = [texts(base), texts(screen)];
  const changes = [...new Set([...seen.keys(), ...mine.keys()])].filter((path) => mine.get(path) !== seen.get(path)).map((path) => ({ path, text: mine.get(path) ?? null, expected: seen.get(path) ?? null }));
  const next = together(changes, stored, new Map([...texts(deleted), ...seen]), (data, kind, slug) => {
    const item = snapshotItem(screen, kind, slug) ?? snapshotItem(deleted, kind, slug);
    return item && restoreItem(data, item, true);
  });
  const files = Object.fromEntries([...new Map([...stored, ...next])].filter((entry): entry is [string, string] => entry[1] !== null));
  return { files, ...(await loadWorkspace(createMemoryAdapter(files)))! };
};

describe('saving over what another tab of the browser stored', () => {
  for (const kind of ['diagram', 'doc', 'sketch'] as const) {
    const [slug, change] = write[kind];
    const gone = removeItem(opened, kind, slug), written = change(opened);

    it(`keeps a ${kind} written in one tab and deleted in the other, whole and in its place, whoever saves last`, async () => {
      for (const { data, missing } of [await saveOver(opened, written, texts(gone)), await saveOver(opened, gone, texts(written))]) {
        expect(missing).toEqual([]);
        expect(filed(data)).toEqual(filed(written));
      }
    });

    it(`deletes a ${kind} nobody was writing`, async () => {
      const renamed = { ...opened, manifest: { ...opened.manifest, name: 'Outro nome' } };
      for (const { files, data } of [await saveOver(opened, gone, texts(renamed)), await saveOver(opened, renamed, texts(gone))]) {
        expect(data.manifest.name).toBe('Outro nome');
        expect(snapshotItem(data, kind, slug)).toBeNull();
        expect(Object.keys(files).filter((path) => path.includes(`/${slug}.`))).toEqual([]);
      }
    });

    it(`puts a deleted ${kind} back with what the other tab wrote in it since`, async () => {
      // Deleted here, kept there with something new, and "Desfazer" here before hearing of it.
      const { data } = await saveOver(gone, opened, texts(written), opened);
      expect(filed(data)).toEqual(filed(written));
    });
  }

  it('loses of a diagram only the connection to a node the other tab removed', async () => {
    const base = newWorkspace('Loja', { title: 'Mapa', snapshot: drawn({ op: 'add_node', id: 'API' }, { op: 'add_node', id: 'Fila' }) });
    const at = (...ops: DiagramOp[]): WorkspaceData => ({ ...base, diagrams: { mapa: drawn(...ops) } });
    const removed = at({ op: 'add_node', id: 'API' });
    const connected = at({ op: 'add_node', id: 'API' }, { op: 'add_node', id: 'Fila' }, { op: 'add_node', id: 'Solto' }, { op: 'add_node', id: 'Ligado' }, { op: 'connect', from: 'Ligado', to: 'Fila' }, { op: 'connect', from: 'Ligado', to: 'API' });
    const { model } = (await saveOver(base, removed, texts(connected))).data.diagrams.mapa!;
    expect(model.order).toEqual(['API', 'Solto', 'Ligado']);
    expect(model.edges.map(({ from, to }) => [from, to])).toEqual([['Ligado', 'API']]);
    // The other way round the node is still needed: what was done last stays whole.
    const last = (await saveOver(base, connected, texts(removed))).data.diagrams.mapa!;
    expect([...last.model.order].sort()).toEqual(['API', 'Fila', 'Ligado', 'Solto']);
    expect(last.model.edges).toHaveLength(2);
  });

  it('leaves a node both tabs moved where the last one put it', async () => {
    const at = (x: number): WorkspaceData => ({ ...opened, diagrams: { ...opened.diagrams, mapa: { ...opened.diagrams.mapa!, layout: { nodes: { API: { x, y: 0, w: 160, h: 60 } }, edges: {} } } } });
    expect((await saveOver(opened, at(200), texts(at(100)))).data.diagrams.mapa!.layout.nodes.API).toMatchObject({ x: 200 });
  });

  it('keeps what the other tab added to a file this one emptied', async () => {
    const one = { ...opened, concerns: opened.concerns!.slice(0, 1) };
    const { data } = await saveOver(one, { ...one, concerns: [] }, texts(opened));
    expect(data.concerns!.map(({ id }) => id)).toContain('outro');
  });

  it('deletes an item this tab had on screen, also when an older Joinlet had written its file another way', () => {
    const [path, older] = ['diagrams/mapa.strukt.json', '{"nodes":[{"id":"API"}],"version":1}'];
    const texts = (text: string) => new Map<string, string | null>([[path, text]]);
    const remove = (stored: string) => together([{ path, text: null, expected: diagram(['API']) }], texts(stored), texts(older)).get(path);
    expect(remove(older)).toBeNull();
    // Written there since: it stays.
    expect(remove(diagram(['API', 'Novo']))).toBe(diagram(['API', 'Novo']));
  });

  it('writes the generated context from its own screen, and each file even without a readable list', () => {
    const [context, doc] = ['context/llms.txt', 'docs/notas.md'].map((path) => ({ path, text: 'um\n\ndois daqui', expected: 'um\n\ndois' }));
    const stored = new Map<string, string | null>([['context/llms.txt', 'um dali\n\ndois'], ['docs/notas.md', 'um dali\n\ndois'], ['strukt.json', '{']]);
    expect([...together([context!, doc!], stored, new Map())]).toEqual([['context/llms.txt', 'um\n\ndois daqui'], ['docs/notas.md', 'um dali\n\ndois daqui']]);
  });
});
