/**
 * Regenerates `src/diagram/icons/simple-subset.json`: the simple-icons brands (`slug → { title, hex, path }`)
 * the app itself references (curated registry, sample diagrams, fixtures, tests). The full package is ~5 MB of
 * JavaScript, so the registry renders from this subset and only loads the package for a brand outside it
 * (the catalog search and arbitrary `si:` names). Run from `apps/web` after adding a brand to the code or samples:
 *
 *   bun scripts/build-icon-subset.ts
 *
 * It also writes `simple-index.json` (`[slug, title]` of every brand in the package's own order, ~80 KB): the icon picker lists and searches
 * brands from it, so opening the picker never loads the package. `--index` only refreshes both files: the subset keeps its brands.
 *
 * Both files also say on which theme's card a brand is too faint to be seen (`faint`), measured here in a browser: the app puts a
 * plate behind those (`logoPlate`).
 *
 * A word is kept when, stripped of non-alphanumerics (and of a leading `si:`), it is a simple-icons slug.
 * Over-including a common word is harmless: lucide is tried first and the entry is what the package returns.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import * as simple from 'simple-icons';
import { cardColors, legibleBrandColor } from '../src/diagram/palette';
import type { Theme } from '../src/ui/theme';

const root = new URL('../../../', import.meta.url).pathname;
const SCAN = ['apps/web/src', 'apps/web/e2e', 'apps/server/src', 'apps/mcp/src', 'apps/cli/src', 'packages'];
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git']);
const SKIP_FILES = /(logos-subset|lucide-categories|brand-categories|simple-subset|simple-index)\.json$/;
const EXT = /\.(ts|tsx|json|strukt|md)$/;

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) yield* files(path);
    else if (EXT.test(name) && !SKIP_FILES.test(name) && stat.size < 400_000) yield path;
  }
}

const bySlug = new Map<string, { title: string; hex: string; path: string; faint?: Theme }>();
for (const value of Object.values(simple)) {
  if (value && typeof value === 'object' && 'slug' in value && 'path' in value && 'hex' in value && 'title' in value) {
    const icon = value as { slug: string; title: string; hex: string; path: string };
    bySlug.set(icon.slug, { title: icon.title, hex: icon.hex, path: icon.path });
  }
}

/**
 * How far each mark stands from the card, as drawn: 20 px on a 2x screen, mean difference of lightness (CIE L*, 0 to 100)
 * between its ink and the card. The flat color is not enough: MySQL has 3.6:1 on the dark card and its thin lines hardly show.
 */
async function standing(cards: string[]): Promise<Record<string, number[]>> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    return await page.evaluate(async ({ marks, cards }) => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 40, height: 40 });
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      const lightness = (rgb: number[]) => {
        const [r, g, b] = rgb.map((value) => (value <= 10.31 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4));
        const y = 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
        return y > 0.008856 ? 116 * Math.cbrt(y) - 16 : 903.3 * y;
      };
      const result: Record<string, number[]> = {};
      for (const [slug, hex, path] of marks) {
        const image = new Image();
        image.src = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 24 24" fill="#${hex}"><path d="${path}"/></svg>`)}`;
        await image.decode();
        context.clearRect(0, 0, 40, 40);
        context.drawImage(image, 0, 0);
        const { data } = context.getImageData(0, 0, 40, 40);
        result[slug] = cards.map((card) => {
          const behind = [1, 3, 5].map((i) => parseInt(card.slice(i, i + 2), 16));
          let ink = 0, sum = 0;
          for (let i = 0; i < data.length; i += 4) {
            const alpha = data[i + 3]! / 255;
            ink += alpha;
            sum += alpha * Math.abs(lightness(behind.map((value, n) => data[i + n]! * alpha + value * (1 - alpha))) - lightness(behind));
          }
          return sum / ink;
        });
      }
      return result;
    }, { marks: [...bySlug].map(([slug, icon]) => [slug, icon.hex, icon.path] as const), cards });
  } finally { await browser.close(); }
}

/** The least that shows well. Below it a mark gets the other theme's card behind it, unless that one would do no better. */
const ENOUGH = 30;
const stands = await standing((['light', 'dark'] as const).map((theme) => cardColors(undefined, undefined, theme).fill));
for (const [slug, icon] of bySlug) {
  const [light, dark] = stands[slug] as [number, number];
  const theme: Theme = light < dark ? 'light' : 'dark';
  if (Math.min(light, dark) < ENOUGH && legibleBrandColor(`#${icon.hex}`, theme)) icon.faint = theme;
}
for (const theme of ['light', 'dark']) console.log(`too faint on the ${theme} card: ${[...bySlug.values()].filter((icon) => icon.faint === theme).length}`);

const indexOnly = process.argv.includes('--index');
const index = [...bySlug].map(([slug, icon]) => [slug, icon.title, ...(icon.faint ? [icon.faint] : [])]);
writeFileSync(new URL('../src/diagram/icons/simple-index.json', import.meta.url), `${JSON.stringify(index)}\n`);
console.log(`simple-index.json: ${bySlug.size} brands`);

const subsetFile = new URL('../src/diagram/icons/simple-subset.json', import.meta.url);
const used = new Set<string>(indexOnly ? Object.keys(JSON.parse(readFileSync(subsetFile, 'utf8'))) : []);
for (const dir of indexOnly ? [] : SCAN) {
  for (const file of files(join(root, dir))) {
    for (const word of readFileSync(file, 'utf8').toLowerCase().match(/[a-z0-9][a-z0-9:_.-]*/g) ?? []) {
      const slug = word.replace(/^si:/, '').replace(/[^a-z0-9]/g, '');
      if (bySlug.has(slug)) used.add(slug);
    }
  }
}

const subset = Object.fromEntries([...used].sort().map((slug) => [slug, bySlug.get(slug)!]));
writeFileSync(subsetFile, `${JSON.stringify(subset)}\n`);
console.log(`simple-subset.json: ${used.size} of ${bySlug.size} brands`);
