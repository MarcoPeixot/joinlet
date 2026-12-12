import { posix } from 'node:path';
import { digest } from './sourceRules';
import { developmentSource } from './sourceKinds';
import type { RepositoryFact, RepositoryLocale, RepositoryOverview, RepositoryProposal, SourceRef } from './contracts';

/** Bump to propose the overview again to projects that already received one. */
export const OVERVIEW_VERSION = 'system-v1';
export const OVERVIEW_DIAGRAM = 'system-design';
const PER_FILE = 6_000, FILES = 60_000, INVENTORY = 20_000;

const PRIORITY: RegExp[] = [
  /^readme(?:\.md)?$/i,
  /(?:^|\/)(?:package\.json|go\.mod|Cargo\.toml|pyproject\.toml|pom\.xml|build\.gradle(?:\.kts)?)$/,
  /(?:^|\/)(?:(?:docker-)?compose[^/]*\.ya?ml|Dockerfile)$|\.tf$/i,
  /(?:^|\/)(?:main|index|app|server|worker|_layout)\.(?:[cm]?[jt]sx?|py|go|rs|rb|java|kt|cs|php|swift)$/i,
];

/** What a person would open to explain the system: introduction, manifests, deployment, entrypoints, then the files that prove a technology. */
export function overviewFiles(texts: Map<string, string>, facts: RepositoryFact[]): { path: string; text: string }[] {
  const byId = new Map(facts.map((fact) => [fact.id, fact]));
  const inventory = facts
    .filter((fact) => fact.kind !== 'dependency')
    .map((fact) => [
      fact.path ?? fact.label,
      (fact.technologies ?? []).map((t) => t.id).join(', '),
      fact.dependencies.map((d) => byId.get(d.target)?.path ?? byId.get(d.target)?.label).filter(Boolean).slice(0, 25).join(', '),
    ].join(' | '))
    .join('\n')
    .slice(0, INVENTORY);
  const proof = new Set(facts.flatMap((fact) => (fact.technologies ?? []).flatMap((t) => t.refs.slice(0, 1).map((ref) => ref.path))));
  const rank = (path: string) => {
    const index = PRIORITY.findIndex((pattern) => pattern.test(path));
    return index >= 0 ? index : proof.has(path) ? PRIORITY.length : -1;
  };
  const chosen = [...texts.keys()]
    .filter((path) => rank(path) >= 0 && !developmentSource(path))
    .sort((a, b) => rank(a) - rank(b) || a.split('/').length - b.split('/').length || a.localeCompare(b));
  const files = [{ path: 'joinlet:inventory (module | technologies | imports)', text: inventory }];
  let size = 0;
  for (const path of chosen) {
    // Cut at the end only, so line numbers in the evidence stay true.
    const text = texts.get(path)!.slice(0, PER_FILE);
    if (size + text.length > FILES) continue;
    files.push({ path: posix.normalize(path), text });
    size += text.length;
  }
  return files;
}

const clean = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/[\x00-\x1f]+/g, ' ').trim();
  return text && text !== '__proto__' ? text.slice(0, max) : undefined;
};

/** Models miscount lines: the quoted text must exist in the file, and the line is taken from where it really is. */
function anchored(texts: Map<string, string>, ref: unknown): SourceRef | null {
  const { path, line, contains } = (ref ?? {}) as Partial<SourceRef>;
  if (typeof path !== 'string' || typeof contains !== 'string' || !contains.trim()) return null;
  const lines = texts.get(path)?.split(/\r?\n/);
  if (!lines) return null;
  if (typeof line === 'number' && lines[line - 1]?.includes(contains)) return { path, line, contains: contains.slice(0, 400) };
  const found = lines.findIndex((text) => text.includes(contains));
  return found < 0 ? null : { path, line: found + 1, contains: contains.slice(0, 400) };
}

/** Turns the model's answer into a reviewable proposal for a NEW diagram. Components without real evidence are dropped. */
export function overviewProposal(overview: RepositoryOverview | undefined, texts: Map<string, string>, name: string, locale: RepositoryLocale): RepositoryProposal | null {
  if (!overview || !Array.isArray(overview.components) || !Array.isArray(overview.connections)) return null;
  const names = new Set<string>(), ids = new Map<string, string>(), evidence: Record<string, SourceRef[]> = {};
  const unique = (label: string) => {
    let name = label;
    for (let n = 2; names.has(name); n++) name = `${label} ${n}`;
    names.add(name);
    return name;
  };
  const components = overview.components.slice(0, 20).flatMap((component) => {
    const id = clean(component?.id, 80), label = clean(component?.label, 80);
    const refs = (Array.isArray(component?.refs) ? component.refs : []).slice(0, 5).flatMap((ref) => anchored(texts, ref) ?? []);
    return id && label && refs.length && !ids.has(id) ? [{ ...component, id, label, refs }] : [];
  });
  if (components.length < 2) return null;
  const groups = new Map<string, string>(), ops: unknown[] = [];
  for (const group of (Array.isArray(overview.groups) ? overview.groups : []).slice(0, 8)) {
    const id = clean(group?.id, 80), label = clean(group?.label, 80);
    if (!id || !label || !components.some((component) => component.group === id)) continue;
    groups.set(id, unique(label));
    ops.push({ op: 'add_group', id: groups.get(id) });
  }
  for (const component of components) {
    const element = unique(component.label), tech = clean(component.tech, 80), description = clean(component.description, 200);
    const parentId = component.group ? groups.get(component.group) : undefined;
    ids.set(component.id, element);
    evidence[element] = component.refs;
    ops.push({ op: 'add_node', id: element, presentation: 'card', ...(parentId ? { parentId } : {}), ...(tech ? { tech } : {}), ...(description ? { description } : {}) });
  }
  for (const connection of overview.connections.slice(0, 40)) {
    const from = ids.get(String(connection?.from)), to = ids.get(String(connection?.to)), label = clean(connection?.label, 60);
    if (from && to && from !== to) ops.push({ op: 'connect', from, to, ...(label ? { label } : {}) });
  }
  const portuguese = locale === 'pt-BR';
  return {
    id: digest('overview:' + JSON.stringify(ops)).slice(0, 16),
    summary: portuguese ? `Diagrama de sistema com ${components.length} componentes` : `System diagram with ${components.length} components`,
    reason: portuguese
      ? 'Inferido do código por IA, com evidência em cada componente. Aplicar cria um diagrama novo e não altera os existentes.'
      : 'Inferred from the code by AI, with evidence for each component. Applying it creates a new diagram and leaves existing ones unchanged.',
    refs: components.map((component) => component.refs[0]!),
    ops,
    diagram: OVERVIEW_DIAGRAM,
    title: `${portuguese ? 'Sistema' : 'System'} — ${name}`,
    evidence,
  };
}
