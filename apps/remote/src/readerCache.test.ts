import { describe, expect, it, vi } from 'vitest';
import { createReaderCache } from './readerCache';

describe('reusing an opened GitHub workspace', () => {
  const setup = () => {
    let at = 0;
    const cache = createReaderCache<{ revision: number }>(1000, () => at);
    const open = vi.fn(async () => ({ revision: 1 }));
    return { cache, open, later: (ms: number) => { at += ms; } };
  };

  it('opens once for reads close together, and again when the time runs out or when asked to', async () => {
    const { cache, open, later } = setup();
    await cache.get('s1', 'org/repo', open);
    await cache.get('s1', 'org/repo', open);
    expect(open).toHaveBeenCalledTimes(1);
    await cache.get('s1', 'org/repo', open, true);
    expect(open).toHaveBeenCalledTimes(2);
    later(1000);
    await cache.get('s1', 'org/repo', open);
    expect(open).toHaveBeenCalledTimes(3);
  });

  it('never hands one session what another session opened', async () => {
    const { cache, open } = setup();
    await cache.get('s1', 'org/repo', open);
    await cache.get('s2', 'org/repo', open);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('drops a repository after a write, and only outdated copies when its branch moves', async () => {
    const { cache, open } = setup();
    await cache.get('s1', 'org/repo', open);
    await cache.keepOnly('org/repo', 1);
    await cache.get('s1', 'org/repo', open);
    expect(open).toHaveBeenCalledTimes(1);
    await cache.keepOnly('org/repo', 2);
    await cache.get('s1', 'org/repo', open);
    expect(open).toHaveBeenCalledTimes(2);
    cache.forget('org/repo');
    await cache.get('s1', 'org/repo', open);
    expect(open).toHaveBeenCalledTimes(3);
  });

  it('does not keep a failed open', async () => {
    const { cache, open } = setup();
    await expect(cache.get('s1', 'org/repo', async () => { throw new Error('GitHub 502'); })).rejects.toThrow('502');
    await cache.get('s1', 'org/repo', open);
    expect(open).toHaveBeenCalledTimes(1);
  });
});
