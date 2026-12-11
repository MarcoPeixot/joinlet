import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { authorizeInBrowser } from './connectorAuthorize';

const io = { out: () => {} };
const folder = { name: 'loja', locale: 'pt-BR' };

describe('authorizeInBrowser', () => {
  it('accepts only its own state on loopback and returns the code with the verifier behind the challenge', async () => {
    let challenge = '';
    const result = await authorizeInBrowser('https://app.example', folder, io, (url) => {
      const query = new URL(url).searchParams;
      challenge = query.get('challenge')!;
      const callback = `http://127.0.0.1:${query.get('port')}/callback`;
      void (async () => {
        expect((await fetch(`${callback}?code=${'A'.repeat(24)}&state=forged`)).status).toBe(404);
        expect((await fetch(`${callback}?code=${'B'.repeat(24)}&state=${query.get('state')}`)).status).toBe(200);
      })();
    });
    expect(result.code).toBe('B'.repeat(24));
    expect(createHash('sha256').update(result.verifier).digest('hex')).toBe(challenge);
  });

  it('gives up when nobody authorizes', async () => {
    await expect(authorizeInBrowser('https://app.example', folder, io, () => {}, 20)).rejects.toThrow('expirou');
  });
});
