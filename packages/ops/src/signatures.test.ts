import { describe, expect, it } from 'vitest';
import { OP_KINDS, opSignatures } from './schema';

describe('opSignatures', () => {
  it('names every op with its required fields, nested ones included', () => {
    const text = opSignatures();
    for (const kind of OP_KINDS) expect(text).toContain(`${kind}{`);
    expect(text).toContain('connect{from*, to*, connector');
    expect(text).toContain('insert_between{from*, to*, node*{id*');
    expect(text).toContain('move_to_group{id*, parentId*}');
  });
});
