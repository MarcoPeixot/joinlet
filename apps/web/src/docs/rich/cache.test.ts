import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadRichDoc, richKey, saveRichDoc } from './cache';

const memory = new Map<string, string>();
beforeEach(() => {
  memory.clear();
  vi.stubGlobal('localStorage', { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v) });
});
const doc = (text: string) => ({ blocks: [{ type: 'text' as const, markdown: text }] });

describe('richKey', () => {
  it('changes with the title and with any edit, and is stable otherwise', () => {
    expect(richKey('A', 'texto')).toBe(richKey('A', 'texto'));
    expect(richKey('A', 'texto')).not.toBe(richKey('B', 'texto'));
    expect(richKey('A', 'texto')).not.toBe(richKey('A', 'texto.'));
    expect(richKey('A', 'ab')).not.toBe(richKey('Aa', 'b'));
  });
});

describe('rich doc cache', () => {
  it('returns what was saved, only for the same text', () => {
    saveRichDoc(richKey('A', 'v1'), doc('um'));
    expect(loadRichDoc(richKey('A', 'v1'))).toEqual(doc('um'));
    expect(loadRichDoc(richKey('A', 'v2'))).toBeNull();
  });

  it('keeps the eight most recent', () => {
    for (let i = 0; i < 10; i++) saveRichDoc(`k${i}`, doc(String(i)));
    expect(loadRichDoc('k0')).toBeNull();
    expect(loadRichDoc('k1')).toBeNull();
    expect(loadRichDoc('k2')).toEqual(doc('2'));
    expect(loadRichDoc('k9')).toEqual(doc('9'));
  });

  it('never trusts what it reads: a damaged or foreign entry is a miss', () => {
    memory.set('joinlet:richdoc:v1', JSON.stringify([['k', { blocks: [{ type: 'iframe' }] }]]));
    expect(loadRichDoc('k')).toBeNull();
    memory.set('joinlet:richdoc:v1', '{not json');
    expect(loadRichDoc('k')).toBeNull();
    memory.set('joinlet:richdoc:v1', '{"a":1}');
    expect(loadRichDoc('k')).toBeNull();
  });

  it('survives storage that refuses writes', () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new Error('quota'); } });
    expect(() => saveRichDoc('k', doc('x'))).not.toThrow();
  });
});
