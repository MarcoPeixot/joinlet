import { describe, expect, it } from 'vitest';
import { originUrl, remoteIdentity } from './remoteId';

describe('remoteIdentity', () => {
  it('is the same for every way of cloning one repository, and keeps no credentials', async () => {
    const ids = await Promise.all(['git@github.com:Acme/api.git', 'https://github.com/acme/api', 'https://token@github.com/acme/api.git/', 'ssh://git@github.com:22/acme/api.git'].map(remoteIdentity));
    expect(new Set(ids).size).toBe(1);
    expect(ids[0]).toMatch(/^[a-f0-9]{64}$/);
  });
  it('differs between two projects whose folders have the same name', async () => {
    expect(await remoteIdentity('git@github.com:client-a/api.git')).not.toBe(await remoteIdentity('git@github.com:client-b/api.git'));
  });
  it('proves nothing for a local path', async () => {
    for (const url of ['/srv/git/api.git', 'file:///srv/git/api.git', '../api', 'C:\\repos\\api']) expect(await remoteIdentity(url)).toBeNull();
  });
  it('reads origin from a .git/config', () => {
    expect(originUrl('[core]\n\tbare = false\n[remote "fork"]\n\turl = x:y\n[remote "origin"]\n\turl = git@github.com:acme/api.git\n\tfetch = +refs\n')).toBe('git@github.com:acme/api.git');
    expect(originUrl('[core]\n')).toBeNull();
  });
});
