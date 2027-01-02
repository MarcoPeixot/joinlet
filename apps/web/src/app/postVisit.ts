/** `?post=` stays in the address until the diagram of a post's link is on screen (`PostLink`). */
export const arriving = () => new URLSearchParams(globalThis.location?.search).has('post');

/** What would cover the diagram of a post's link: `PostLink` shows it after the person's first look. */
export const covering: (() => void)[] = [];
export function afterFirstLook(show: () => void): void {
  if (arriving()) covering.push(show);
  else show();
}
