/** `?post=` stays in the address until the diagram of a post's link is on screen (`PostLink`). */
const arriving = () => new URLSearchParams(globalThis.location?.search).has('post');

/** Whoever came for the diagram of a post sees it whole first: what would cover it waits for the first touch or key after it opened. */
export function afterFirstLook(show: () => void): void {
  if (!arriving()) { show(); return; }
  const looked = new AbortController();
  for (const type of ['pointerup', 'keydown']) addEventListener(type, () => { if (!arriving()) { looked.abort(); show(); } }, { signal: looked.signal });
}
