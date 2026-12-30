import { afterEach, expect, it, vi } from 'vitest';
import { uiStore } from '../ui/uiStore';
import { catalogStore } from '../workspace/catalog';
import { runFolderImport, useFolderImport } from './folderImport';

const finish: ((files: number) => void)[] = [];
vi.mock('../workspace/boot', () => ({ importFolderArchitecture: () => new Promise<number>((done) => finish.push(done)) }));
const open = (activeId: string) => catalogStore.setState({ activeId });
const of = (id: string) => useFolderImport.getState().byWorkspace[id];
afterEach(() => { useFolderImport.setState({ byWorkspace: {} }); finish.length = 0; });

it('keeps each workspace to its own analysis', async () => {
  open('a');
  const a = runFolderImport({} as never);
  open('b');
  const b = runFolderImport({} as never);
  finish[0]!(3);
  await a;
  expect(of('b')).toEqual({ analyzing: true, files: null });
  expect(of('a')).toBeUndefined();
  finish[1]!(7);
  await b;
  expect(of('b')).toEqual({ analyzing: false, files: 7 });
});

it('drops the confirmation when the panel closes or the person moves to another workspace', async () => {
  for (const moveOn of [() => uiStore.setState({ rightPanel: null }), () => open('other')]) {
    open('a');
    uiStore.setState({ rightPanel: 'github' });
    const run = runFolderImport({} as never);
    finish.at(-1)!(2);
    await run;
    expect(of('a')?.files).toBe(2);
    moveOn();
    expect(of('a')).toBeUndefined();
  }
});

it('asks before the page is left while analyzing, and finishes with the panel closed', async () => {
  const page = new EventTarget();
  vi.stubGlobal('addEventListener', page.addEventListener.bind(page));
  vi.stubGlobal('removeEventListener', page.removeEventListener.bind(page));
  const leaving = () => { const event = new Event('beforeunload', { cancelable: true }); page.dispatchEvent(event); return event.defaultPrevented; };
  open('a');
  uiStore.setState({ rightPanel: 'github' });
  const run = runFolderImport({} as never);
  uiStore.setState({ rightPanel: null });
  expect(leaving()).toBe(true);
  finish.at(-1)!(4);
  expect(await run).toBe(4);
  expect(of('a')?.files).toBe(4);
  expect(leaving()).toBe(false);
  vi.unstubAllGlobals();
});
