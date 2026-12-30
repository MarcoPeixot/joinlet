import { expect, it } from 'vitest';
import { keepListed, listedFiles } from './repositoryList';

const manifest = (docs: string[], diagrams: string[] = []) => JSON.stringify({ version: 1, name: 'w', diagrams: diagrams.map((slug) => ({ slug })), docs: docs.map((slug) => ({ slug })), sketches: [] });
const slugs = (text: string) => (JSON.parse(text) as { docs: { slug: string }[] }).docs.map((entry) => entry.slug);

it('puts a missing item back after the one it followed', () => {
  expect(slugs(keepListed(manifest(['a', 'b', 'new']), manifest(['first', 'a', 'gone', 'x', 'y', 'b']), (main) => main !== 'docs/gone.md'))).toEqual(['first', 'a', 'x', 'y', 'b', 'new']);
});

// Generous for a slow CI machine: each of these took several seconds when the cost grew with the square.
it('costs no more than the size of the lists', () => {
  const many = (prefix: string) => Array.from({ length: 40_000 }, (_, i) => prefix + i);
  const started = performance.now();
  expect(slugs(keepListed(manifest(many('a')), manifest(many('b')), () => true))).toHaveLength(80_000);
  const files = many('d').map((slug) => `diagrams/${slug}.strukt.json`);
  expect(listedFiles(manifest([], many('d')), files)).toEqual(files);
  expect(performance.now() - started).toBeLessThan(4000);
});
