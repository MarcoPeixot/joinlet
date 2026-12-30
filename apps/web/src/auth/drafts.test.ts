import { describe, expect, it } from 'vitest';
import { emptyModel } from '@strukt/core';
import { newWorkspace, workspaceFiles } from '@strukt/workspace';
import { draftId, FILE_LIMIT, fitDraft, hasOwnWork, itemTitles } from './drafts';

const pristine = () => workspaceFiles(newWorkspace('Meu workspace', { title: 'Exemplo', snapshot: { model: emptyModel(), layout: { nodes: {}, edges: {} } } }));
const manifest = (extra: object) => JSON.stringify({ ...JSON.parse(pristine()['strukt.json']!), ...extra });

describe('drafts made without an account', () => {
  it('offers any difference from what a first visit writes, and only that', () => {
    expect(hasOwnWork(pristine(), pristine())).toBe(false);
    expect(hasOwnWork({ ...pristine(), 'strukt.schema.json': '{}', 'context/llms.txt': 'x' }, pristine())).toBe(false);
    const changes: Record<string, string>[] = [
      { 'strukt.json': manifest({ name: 'Loja' }) },
      { 'strukt.json': manifest({ logo: 'data:image/png;base64,AA==' }) },
      { 'diagrams/exemplo.layout.json': '{"nodes":{"A":{"x":9,"y":9}}}' },
      { 'diagrams/exemplo.flows.json': '[]' },
      { 'library.json': '{}' },
    ];
    for (const changed of changes) expect(hasOwnWork({ ...pristine(), ...changed }, pristine()), Object.keys(changed)[0]).toBe(true);
  });

  it('gives the same content the same id', async () => {
    expect(await draftId({ a: '1', b: '2' })).toBe(await draftId({ b: '2', a: '1' }));
    expect(await draftId({ a: '1' })).not.toBe(await draftId({ a: '2' }));
  });

  it('leaves behind a whole item whose file is too large, and names it', () => {
    const files = {
      'strukt.json': manifest({ sketches: [{ slug: 'foto', title: 'Foto grande' }], docs: [{ slug: 'nota', title: 'Nota' }] }),
      'sketches/foto.excalidraw': 'x'.repeat(FILE_LIMIT + 1),
      'docs/nota.md': '# Nota',
    };
    expect(itemTitles(files)).toContain('Foto grande');
    const fitted = fitDraft(files);
    expect(fitted.large).toEqual(['Foto grande']);
    expect(fitted.full).toEqual([]);
    expect(Object.keys(fitted.files).sort()).toEqual(['docs/nota.md', 'strukt.json']);
    expect(itemTitles(fitted.files)).not.toContain('Foto grande');
  });

  it('drops old versions before any item when the whole workspace is too large', () => {
    const files: Record<string, string> = { 'strukt.json': manifest({}) };
    for (let n = 10; n < 40; n++) files[`versions/exemplo/${n}.json`] = 'x'.repeat(FILE_LIMIT);
    const fitted = fitDraft(files);
    expect(fitted.full).toEqual([]);
    expect(fitted.versions).toBeGreaterThan(0);
    expect(fitted.files['versions/exemplo/10.json']).toBeUndefined();
    expect(fitted.files['versions/exemplo/39.json']).toBeDefined();
    expect(itemTitles(fitted.files)).toContain('Exemplo');
  });

  it('drops the oldest versions first, whichever diagram they are of', () => {
    const files: Record<string, string> = { 'strukt.json': manifest({}) };
    for (let n = 10; n < 24; n++) files[`versions/zebra/20260101T0000${n}Z-a.json`] = 'x'.repeat(FILE_LIMIT);
    for (let n = 30; n < 44; n++) files[`versions/abelha/20260101T0000${n}Z-a.json`] = 'x'.repeat(FILE_LIMIT);
    const fitted = fitDraft(files);
    expect(fitted.versions).toBe(2);
    expect(Object.keys(fitted.files)).not.toContain('versions/zebra/20260101T000011Z-a.json');
    expect(Object.keys(fitted.files)).toContain('versions/abelha/20260101T000030Z-a.json');
  });
});
