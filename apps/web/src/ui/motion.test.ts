import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('takes every moving part from ui/motion, which shows also without the file of the animations', () => {
  const files = readdirSync(join(import.meta.dirname, '..'), { recursive: true, encoding: 'utf8' }).filter((file) => /\.tsx?$/.test(file));
  expect(files.filter((file) => /import \{[^}]*\bm\b[^}]*\} from 'motion\/react'/.test(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')))).toEqual([join('ui', 'motion.ts')]);
});
