import { describe, expect, it } from 'vitest';
import { createMemoryAdapter } from '../storage';
import { RepositoryEngine } from './engine';
import { extractRepositoryFacts } from './facts';
import { repositoryPresentation } from './presentation';
import { overviewFiles, overviewProposal } from './overview';
import { DEFAULT_REPOSITORY_CONFIG, type RepositoryAnalyzer, type RepositoryOverview } from './contracts';

const GO = new Map([
  ['go.mod', 'module shop\n'],
  ['cmd/api/main.go', 'package main\nimport (\n  "context"\n  "net/http"\n  "github.com/redis/go-redis/v9"\n)\nfunc main() {}\n'],
  ['compose.yml', 'services:\n  redis:\n    image: redis:7\n'],
]);
const answer: RepositoryOverview = {
  groups: [{ id: 'g', label: 'Backend' }, { id: 'empty', label: 'Vazio' }],
  components: [
    // Wrong line number on purpose: the quoted text decides.
    { id: 'api', label: 'API', tech: 'Go', group: 'g', refs: [{ path: 'cmd/api/main.go', line: 99, contains: 'func main()' }] },
    { id: 'redis', label: 'Redis', refs: [{ path: 'compose.yml', line: 3, contains: 'image: redis:7' }] },
    { id: 'ghost', label: 'Kafka', refs: [{ path: 'compose.yml', line: 1, contains: 'kafka' }] },
  ],
  connections: [{ from: 'api', to: 'redis', label: 'fila' }, { from: 'api', to: 'ghost' }],
};
const reader = (files: Map<string, string>) => ({
  async revision() { return 'r1'; },
  async list() { return [...files.keys()].map((path) => ({ path, revision: '1' })); },
  async read(path: string) { return files.get(path) ?? null; },
});

describe('module map', () => {
  it('leaves the standard library out unless the dependency view is asked for', async () => {
    const facts = await extractRepositoryFacts(GO);
    const labels = (view?: 'dependencies') => Object.values(repositoryPresentation(facts, { ...DEFAULT_REPOSITORY_CONFIG, view }, new Map()).model.elements).map((e) => e.label ?? e.id);
    expect(labels()).toContain('github.com/redis/go-redis/v9');
    expect(labels()).not.toContain('context');
    expect(labels('dependencies')).toContain('context');
  });
});

describe('system overview', () => {
  it('sends what explains the system, with the inventory first', async () => {
    const files = overviewFiles(GO, await extractRepositoryFacts(GO));
    expect(files[0]!.path).toMatch(/^joinlet:inventory/);
    expect(files.map((f) => f.path)).toEqual(expect.arrayContaining(['go.mod', 'compose.yml', 'cmd/api/main.go']));
  });

  it('proposes only what has evidence, with the real line', () => {
    const proposal = overviewProposal(answer, GO, 'shop', 'pt-BR')!;
    expect(proposal.diagram).toBe('system-design');
    expect(proposal.ops).toEqual([
      { op: 'add_group', id: 'Backend' },
      { op: 'add_node', id: 'API', presentation: 'card', parentId: 'Backend', tech: 'Go' },
      { op: 'add_node', id: 'Redis', presentation: 'card' },
      { op: 'connect', from: 'API', to: 'Redis', label: 'fila' },
    ]);
    expect(proposal.evidence!.API![0]).toMatchObject({ line: 7 });
    expect(overviewProposal({ components: [answer.components[2]!], connections: [] }, GO, 'shop', 'en')).toBeNull();
  });

  it('is proposed once by the engine and not again after being dismissed', async () => {
    let overviews = 0;
    const analyzer: RepositoryAnalyzer = {
      overview: true,
      async analyze(input) {
        if (input.task !== 'overview') return { facts: [], proposals: [] };
        overviews++;
        return { facts: [], proposals: [], overview: answer };
      },
    };
    const storage = createMemoryAdapter({});
    const first = await new RepositoryEngine(reader(GO), storage, analyzer).run({ name: 'shop' });
    expect(first.status.proposals.map((p) => p.diagram)).toEqual(['system-design']);
    const state = JSON.parse((await storage.read('repository-state.json'))!);
    await storage.write('repository-state.json', JSON.stringify({ ...state, proposals: [] }));
    const second = await new RepositoryEngine(reader(GO), storage, analyzer).run({ name: 'shop' });
    expect(second.status.proposals).toEqual([]);
    expect(overviews).toBe(1);
  });
});
