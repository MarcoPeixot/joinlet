import * as simple from 'simple-icons';
import { describe, expect, it } from 'vitest';
import { cardColors, legibleBrandColor } from '../palette';
import core from './simple-core.json';
import index from './simple-index.json';
import subset from './simple-subset.json';

const brands = (Object.values(simple) as unknown[])
  .filter((value): value is { slug: string; title: string; hex: string } => !!value && typeof value === 'object' && 'slug' in value && 'path' in value && 'hex' in value && 'title' in value);
const faint = new Map(index.map(([slug, , theme]) => [slug, theme]));
const REGENERATE = 'regenerate with `cd apps/web && bun scripts/build-icon-subset.ts --index && bun build/startupIcons.ts`';

/** The picker lists brands from `simple-index.json` instead of loading the whole package: it must not drift from it. */
describe('simple-index.json', () => {
  it('lists every brand of the installed simple-icons, with its title, in the package order', () => {
    expect(index.map(([slug, title]) => [slug, title]), REGENERATE).toEqual(brands.map(({ slug, title }) => [slug, title]));
  });

  it('flags every mark whose own color is too close to a card, and the other files agree with it', () => {
    /** CIE L*, 0 to 100. */
    const lightness = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 116 * Math.cbrt(0.2126 * r! + 0.7152 * g! + 0.0722 * b!) - 16;
    };
    for (const theme of ['light', 'dark'] as const) {
      const card = lightness(cardColors(undefined, undefined, theme).fill);
      // As drawn a mark only gets closer to the card: below the minimum here, it is below it there too.
      const close = brands.filter(({ hex }) => Math.abs(lightness(`#${hex}`) - card) < 30 && legibleBrandColor(`#${hex}`, theme)).map(({ slug }) => slug);
      expect(close.length).toBeGreaterThan(100);
      expect(close.filter((slug) => faint.get(slug) !== theme), REGENERATE).toEqual([]);
    }
    for (const [slug, icon] of Object.entries<{ hex: string; faint?: string }>({ ...subset, ...core })) expect(icon.faint, slug).toBe(faint.get(slug));
  });
});
