import { describe, expect, it } from 'vitest';
import { createMemoryAdapter } from '@strukt/workspace';
import { RepositoryEngine } from '@strukt/workspace/repository';
import type { RepositoryAnalyzer } from '@strukt/workspace/repository-contracts';
import { applyRepositoryProposal } from './repositoryReview';
import { repositoryAnalyzer } from './repositoryAi';

const files = new Map([
  ['package.json', '{"name":"shop"}'],
  ['src/api.ts', 'import redis from "redis";\nexport const api = redis;\n'],
]);
const reader = {
  async revision() { return 'r1'; },
  async list() { return [...files.keys()].map((path) => ({ path, revision: '1' })); },
  async read(path: string) { return files.get(path) ?? null; },
};

describe('applying a system overview', () => {
  it('creates a new diagram with evidence per component and leaves the module map alone', async () => {
    // The real analyzer over a fake provider: the tool call it asks for is what the engine receives.
    const analyzer: RepositoryAnalyzer = repositoryAnalyzer({ beta: { messages: { create: async (params: { tools: { name: string }[] }) => ({
      content: [params.tools[0]!.name === 'system_overview'
        ? { type: 'tool_use', name: 'system_overview', input: {
          components: [
            { id: 'a', label: 'API', refs: [{ path: 'src/api.ts', line: 2, contains: 'export const api' }] },
            { id: 'r', label: 'Redis', refs: [{ path: 'src/api.ts', line: 1, contains: 'from "redis"' }] },
          ],
          connections: [{ from: 'a', to: 'r', label: 'cache' }],
        } }
        : { type: 'tool_use', name: 'repository_analysis', input: { facts: [], proposals: [] } }],
    }) } } } as never, 'model');
    const storage = createMemoryAdapter({});
    const result = await new RepositoryEngine(reader, storage, analyzer).run({ name: 'shop', locale: 'pt-BR' });
    const map = await storage.read('diagrams/repository.strukt.json');
    await applyRepositoryProposal(storage, reader, result.status.proposals[0]!);
    const manifest = JSON.parse((await storage.read('strukt.json'))!);
    const created = manifest.diagrams.find((d: { title: string }) => d.title === 'Sistema — shop');
    const diagram = JSON.parse((await storage.read(`diagrams/${created.slug}.strukt.json`))!);
    expect(diagram.nodes.map((n: { id: string }) => n.id)).toEqual(['API', 'Redis']);
    expect(JSON.parse((await storage.read(`diagrams/${created.slug}.layout.json`))!).nodes.API).toBeTruthy();
    expect(Object.keys(JSON.parse((await storage.read('evidence.json'))!)[created.slug])).toEqual(['API', 'Redis']);
    expect(await storage.read('diagrams/repository.strukt.json')).toBe(map);
    expect(JSON.parse((await storage.read('repository-state.json'))!).proposals).toEqual([]);
  });
});
