import { describe, expect, it } from 'vitest';
import { NO_SELECTION, select } from './sidebarSelection';

const order = ['diagram:a', 'diagram:b', 'doc:c', 'doc:d'];

describe('sidebar multi-selection', () => {
  it('a first ⌘ click keeps the open item and adds the clicked one; a second removes it', () => {
    const two = select(NO_SELECTION, 'doc:c', order, 'toggle', 'diagram:a');
    expect(two.keys).toEqual(['diagram:a', 'doc:c']);
    expect(select(two, 'doc:c', order, 'toggle', 'diagram:a').keys).toEqual(['diagram:a']);
  });
  it('⇧ click selects the visible range from the anchor, in either direction', () => {
    const anchored = select(NO_SELECTION, 'doc:c', order, 'one', null);
    expect(anchored.keys).toEqual([]);
    const up = select(anchored, 'diagram:a', order, 'range', null);
    expect(up.keys).toEqual(['diagram:a', 'diagram:b', 'doc:c']);
    expect(select(up, 'doc:d', order, 'range', null).keys).toEqual(['doc:c', 'doc:d']);
  });
  it('falls back to the clicked row when the anchor is no longer visible', () => {
    expect(select({ keys: [], anchor: 'doc:folded' }, 'doc:d', order, 'range', null)).toEqual({ keys: ['doc:d'], anchor: 'doc:d' });
  });
});
