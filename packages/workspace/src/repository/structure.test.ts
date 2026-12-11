import { describe, expect, it } from 'vitest';
import { computeRects } from '@strukt/core';
import type { Rect } from '@strukt/core';
import { extractRepositoryFacts } from './facts';
import { repositoryPresentation } from './presentation';
import { DEFAULT_REPOSITORY_CONFIG } from './contracts';
import { RepositoryEngine } from './engine';
import { createMemoryAdapter } from '../storage';

const flat = () => new Map<string, string>(Object.entries({
  'README.md': '# Twin\n',
  'backend/main.py': 'from app.routers import pix\n',
  'backend/app/routers/pix.py': 'from app.services.ledger import post\nfrom app.models.tx import Tx\n',
  'backend/app/routers/health.py': 'import os\n',
  'backend/app/services/ledger.py': 'from app.models.tx import Tx\nfrom app.db.session import get_db\n',
  'backend/app/models/tx.py': 'import sqlalchemy\n',
  'backend/app/db/session.py': 'import sqlalchemy\n',
  'frontend/src/pages/Home.tsx': "import { Chart } from '../components/Chart';\nimport { api } from '../lib/api';\n",
  'frontend/src/components/Chart.tsx': "import React from 'react';\n",
  'frontend/src/lib/api.ts': 'export const api = 1;\n',
  'ml/train.py': 'import numpy\n',
}));
const paths = (facts: Awaited<ReturnType<typeof extractRepositoryFacts>>) => facts.filter((f) => f.kind === 'module').map((f) => f.path).sort();

describe('module boundaries in repositories without src/ or packages/', () => {
  it('splits a wrapper folder where it first branches, keeping the entry files as the folder itself', async () => {
    expect(paths(await extractRepositoryFacts(flat(), true))).toEqual([
      'backend', 'backend/app/db', 'backend/app/models', 'backend/app/routers', 'backend/app/services',
      'frontend/src/components', 'frontend/src/lib', 'frontend/src/pages', 'ml',
    ]);
  });

  it('resolves Python packages without __init__.py to their module instead of a library called "app"', async () => {
    const facts = await extractRepositoryFacts(flat(), true);
    expect(facts.some((f) => f.kind === 'dependency' && f.label === 'app')).toBe(false);
    const byPath = new Map(facts.map((f) => [f.path, f]));
    const targets = (path: string) => byPath.get(path)!.dependencies.map((d) => facts.find((f) => f.id === d.target)!.path).sort();
    expect(targets('backend')).toEqual(['backend/app/routers']);
    expect(targets('backend/app/routers')).toEqual(['backend/app/models', 'backend/app/services']);
    expect(targets('backend/app/services')).toEqual(['backend/app/db', 'backend/app/models']);
  });

  it('leaves single-purpose folders and conventional src/ layouts as they were', async () => {
    const files = new Map(Object.entries({ 'tools/run.py': 'import os\n', 'src/api/index.ts': 'export const a = 1;\n', 'src/db/index.ts': 'export const b = 1;\n' }));
    expect(paths(await extractRepositoryFacts(files))).toEqual(['src/api', 'src/db', 'tools']);
  });
});

describe('how the module map is grouped', () => {
  const present = async (view?: 'modules' | 'dependencies') => {
    const facts = await extractRepositoryFacts(flat(), true);
    return repositoryPresentation(facts, { ...DEFAULT_REPOSITORY_CONFIG, locale: 'pt-BR', ...(view ? { view } : {}) }, new Map(facts.map((f) => [f.id, f.label])), true);
  };
  it('names a group after its folder once, with a friendly title when the folder is well known', async () => {
    const { model } = await present();
    const groups = model.order.map((id) => model.elements[id]!).filter((e) => e.kind === 'group').map((e) => e.label).sort();
    expect(groups).toEqual(['Interface · frontend', 'Servidor · backend']);
  });
  it('groups modules the same way when libraries are drawn too, with libraries left outside', async () => {
    const { model, mode } = await present('dependencies');
    expect(mode).toBe('dependencies');
    const sqlalchemy = Object.values(model.elements).find((e) => e.label === 'sqlalchemy')!;
    expect(sqlalchemy.parentId).toBeUndefined();
    expect(model.order.filter((id) => model.elements[id]!.kind === 'group')).toHaveLength(2);
  });
  it('does not repeat an unknown folder name in its group title', async () => {
    const facts = await extractRepositoryFacts(new Map(Object.entries({ 'zeta/a/x.ts': 'export const a=1;\n', 'zeta/b/y.ts': 'export const b=1;\n' })), true);
    const { model } = repositoryPresentation(facts, { ...DEFAULT_REPOSITORY_CONFIG, view: 'modules' }, new Map(facts.map((f) => [f.id, f.label])), true);
    expect(Object.values(model.elements).find((e) => e.kind === 'group')!.label).toBe('zeta');
  });
});

describe('engine: when the refined structure applies', () => {
  const reader = (files: Map<string, string>) => ({ list: async () => [...files].map(([path, text]) => ({ path, revision: text, bytes: text.length })), read: async (path: string) => files.get(path) ?? null, revision: async () => JSON.stringify([...files]) });
  const labels = (data: Awaited<ReturnType<RepositoryEngine['run']>>['data']) => Object.values(data.diagrams.repository!.model.elements).map((e) => e.label).sort();

  it('gives a new connection the refined structure and lays it out without overlaps', async () => {
    const adapter = createMemoryAdapter(), result = await new RepositoryEngine(reader(flat()), adapter).run({ name: 'Twin', locale: 'pt-BR' });
    expect(JSON.parse((await adapter.read('repository-state.json'))!).structure).toBe('v2');
    expect(labels(result.data)).toEqual(expect.arrayContaining(['Interface · frontend', 'Servidor · backend', 'routers', 'services', 'models', 'db', 'components', 'pages']));
    const { model, layout } = result.data.diagrams.repository!, rects = computeRects(model, layout);
    const overlaps = (p: Rect, q: Rect) => !(p.x + p.w <= q.x || q.x + q.w <= p.x || p.y + p.h <= q.y || q.y + q.h <= p.y);
    // Siblings never overlap: at the top level (groups hug their children) and inside every group.
    const families = [model.order.filter((id) => !model.elements[id]!.parentId), ...model.order.filter((id) => model.elements[id]!.kind === 'group').map((group) => model.order.filter((id) => model.elements[id]!.parentId === group))];
    for (const family of families) for (const a of family) for (const b of family) if (a < b) expect(overlaps(rects[a]!, rects[b]!), `${a} overlaps ${b}`).toBe(false);
  });

  it('keeps the module ids of a workspace analyzed before the refinement', async () => {
    const adapter = createMemoryAdapter(), engine = new RepositoryEngine(reader(flat()), adapter);
    await engine.run({ name: 'Twin' });
    const state = JSON.parse((await adapter.read('repository-state.json'))!);
    delete state.structure;
    const legacy = createMemoryAdapter({ ...Object.fromEntries(await Promise.all((await adapter.list()).map(async (path) => [path, (await adapter.read(path))!]))), 'repository-state.json': JSON.stringify(state) });
    const again = await new RepositoryEngine(reader(flat()), legacy).run({ name: 'Twin' });
    expect(JSON.parse((await legacy.read('repository-state.json'))!).structure).toBeUndefined();
    expect(labels(again.data)).not.toContain('routers');
  });
});
