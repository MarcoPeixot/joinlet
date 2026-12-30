import { expect, it } from 'vitest';
import { DETAIL } from './errors';
import { serverText } from './fromServer';

it('shows an unknown sentence already in the reader\'s language as written', () => {
  expect(serverText('A branch nova não pode ser apagada: faça merge antes.')).toBe('A branch nova não pode ser apagada: faça merge antes.');
  expect(serverText('quota do provedor esgotada')).not.toContain(DETAIL);
  expect(serverText('invalid_grant').split(DETAIL)[1]).toBe('invalid_grant');
  expect(serverText('{"message":"não"}').split(DETAIL)[1]).toBe('{"message":"não"}');
});

it('keeps what the reader cannot use in the collapsed detail', () => {
  const [sentence, detail] = serverText('Frobnication backend failed.').split(DETAIL);
  expect(sentence).not.toContain('Frobnication');
  expect(detail).toBe('Frobnication backend failed.');
  expect(serverText('Too many sign-in attempts. Try again in a minute.')).not.toContain(DETAIL);
});

it('does not blame the internet for an answer that is not JSON', async () => {
  const { errorText } = await import('./errors');
  expect(errorText(new SyntaxError("Unexpected token '<', \"<html>\" is not valid JSON"))).toMatch(/inesperado|unexpected/);
  expect(errorText(new SyntaxError('JSON.parse: unterminated string at line 1'))).toMatch(/inesperado|unexpected/);
});
