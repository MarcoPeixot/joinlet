import { uiStore } from '../ui/uiStore';

/** `?post=` stays in the address until the diagram of a post's link is on screen (`PostLink`). */
export const arriving = () => new URLSearchParams(globalThis.location?.search).has('post');

let looked: Promise<void> | undefined;
/**
 * Whoever came for the diagram of a post sees it whole first: what would cover it waits for the first touch or key after
 * it opened, and for the notice on screen by then (a link to no diagram) to have had its time.
 */
export function afterFirstLook(show: () => void): void {
  if (!arriving()) { show(); return; }
  looked ??= new Promise((done) => {
    const touch = new AbortController();
    for (const type of ['pointerup', 'keydown']) addEventListener(type, () => {
      if (arriving()) return;
      touch.abort();
      const free = () => { if (uiStore.getState().toast === null) { stop(); done(); } };
      const stop = uiStore.subscribe(free);
      free();
    }, { signal: touch.signal });
  });
  void looked.then(show);
}
