import { applyOps, emptyModel } from '@strukt/core';
import type { DiagramOp } from '@strukt/core';

/** Nested local storage and a remote, with the feedback paths of a Git diagram. */
export function gitCompositionFixture() {
  const ops: DiagramOp[] = [
    { op: 'set_style', set: { direction: 'down' } },
    { op: 'add_group', id: 'Client' },
    { op: 'add_group', id: 'Git', parentId: 'Client' },
    { op: 'add_group', id: 'Objects', parentId: 'Git' },
    { op: 'add_group', id: 'Remote' },
    ...['Working', 'Index'].map((id): DiagramOp => ({ op: 'add_node', id, parentId: 'Client', presentation: 'card' })),
    ...['Store', 'Blob', 'Tree', 'Commit', 'Packfiles'].map((id): DiagramOp => ({ op: 'add_node', id, parentId: 'Objects', presentation: 'card' })),
    ...['Refs', 'Transport'].map((id): DiagramOp => ({ op: 'add_node', id, parentId: 'Git', presentation: 'card' })),
    ...['RemoteObjects', 'RemoteRefs'].map((id): DiagramOp => ({ op: 'add_node', id, parentId: 'Remote', presentation: 'card' })),
    ...[['Working','Index'], ['Index','Store'], ['Store','Blob'], ['Blob','Tree'], ['Tree','Commit'], ['Commit','Packfiles'], ['Commit','Refs'], ['Packfiles','Transport'], ['Transport','RemoteObjects'], ['RemoteObjects','Store'], ['RemoteRefs','Refs'], ['Refs','Working']].map(([from,to]): DiagramOp => ({ op: 'connect', from: from!, to: to! })),
  ];
  const result = applyOps(emptyModel(), ops);
  if (!result.ok) throw Error(result.error.message);
  return result.model;
}
