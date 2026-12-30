import { expect, it } from 'vitest';
import { projectionDelay } from './projectionDelay';

it('writes a Cloud room after 1 s and keeps GitHub rooms, where each write is a commit, at 2.5 s', () => {
  expect(projectionDelay('cloud:team')).toBe(1000);
  expect(projectionDelay('org/project')).toBe(2500);
});
