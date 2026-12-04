import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { initLocalProject } from './projectInit';
import { buildDefaultArchitecture, collectRepoSnapshot, formatRepoPromptContext } from './repoDiscovery';

const temps: string[] = [];
afterEach(async () => {
  for (const dir of temps.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe('repoDiscovery', () => {
  it('scans a monorepo safely, ignores secrets, and builds a formatted default architecture diagram', async () => {
    const root = await mkdtemp(join(tmpdir(), 'joinlet-discover-'));
    temps.push(root);
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'acme-platform', private: true }));
    await writeFile(join(root, '.env'), 'DATABASE_URL=postgres://secret:password@localhost/db\n');
    await writeFile(join(root, 'README.md'), '# Acme Platform\nSistema de pedidos.\n');
    await mkdir(join(root, 'apps', 'web'), { recursive: true });
    await writeFile(join(root, 'apps', 'web', 'package.json'), JSON.stringify({ name: '@acme/web', dependencies: { react: '^19', vite: '^6', '@acme/shared': 'workspace:*' } }));
    await mkdir(join(root, 'apps', 'api'), { recursive: true });
    await writeFile(join(root, 'apps', 'api', 'package.json'), JSON.stringify({ name: '@acme/api', dependencies: { hono: '^4', pg: '^8', ioredis: '^5', '@acme/shared': 'workspace:*' } }));
    await mkdir(join(root, 'packages', 'shared'), { recursive: true });
    await writeFile(join(root, 'packages', 'shared', 'package.json'), JSON.stringify({ name: '@acme/shared', dependencies: { typescript: '^5' } }));

    const snapshot = await collectRepoSnapshot(root);
    expect(snapshot.projectName).toBe('acme-platform');
    expect(snapshot.files).not.toContain('.env');
    expect(formatRepoPromptContext(snapshot)).not.toContain('password');
    expect(snapshot.modules.map((m) => m.label)).toEqual(expect.arrayContaining(['Web', 'Api', 'Shared']));
    expect(snapshot.infra.map((i) => i.label)).toEqual(expect.arrayContaining(['PostgreSQL', 'Redis']));

    await initLocalProject(root);
    const result = await buildDefaultArchitecture(root);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.nodeCount).toBeGreaterThanOrEqual(5);
      expect(result.edgeCount).toBeGreaterThanOrEqual(3);
      const diagram = JSON.parse(await readFile(join(root, '.arch', 'diagrams', `${result.slug}.strukt.json`), 'utf8')) as { nodes: unknown[] };
      const layout = JSON.parse(await readFile(join(root, '.arch', 'diagrams', `${result.slug}.layout.json`), 'utf8')) as { nodes: Record<string, { x: number; y: number }> };
      expect(diagram.nodes.length).toBe(result.nodeCount);
      expect(Object.keys(layout.nodes).length).toBe(result.nodeCount);
      const evidence = JSON.parse(await readFile(join(root, '.arch', 'evidence.json'), 'utf8')) as Record<string, unknown>;
      expect(evidence[result.slug]).toBeDefined();
    }
  });
});
