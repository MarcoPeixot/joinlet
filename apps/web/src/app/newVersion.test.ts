import { describe, expect, it } from 'vitest';
import { entryScript } from './newVersion';

describe('entryScript', () => {
  it('reads the hashed entry of a built page and ignores a dev page', () => {
    expect(entryScript('<script type="module" crossorigin src="/assets/index-Ab12.js"></script>')).toBe('/assets/index-Ab12.js');
    expect(entryScript('<script type="module" src="/src/main.tsx"></script>')).toBeNull();
  });
});
