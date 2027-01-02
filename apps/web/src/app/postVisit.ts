/** `?post=` stays in the address until the diagram of a post's link is on screen (`PostLink`). */
export const arriving = () => new URLSearchParams(globalThis.location?.search).has('post');

/** What would cover the diagram of a post's link: `PostLink` shows it after the person's first look. */
export const covering: (() => void)[] = [];
export function afterFirstLook(show: () => void): void {
  if (arriving()) covering.push(show);
  else show();
}

/** Up to 50 characters, which keeps https://app.joinlet.co/?post=<name> under 80. */
const NAME = /^[a-z0-9-]{1,50}$/;

/** A file of our own address; null when it is not there. */
async function get(path: string): Promise<string | null> {
  const response = await fetch(path, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
  if (response.status >= 500) throw new Error(String(response.status));
  return response.ok ? response.text() : null;
}

interface PostFiles { diagram: Promise<string | null>; positions: Promise<string | null> }
function download(name: string): PostFiles {
  if (!NAME.test(name)) return { diagram: Promise.resolve(null), positions: Promise.resolve(null) };
  const diagram = get(`/posts/${name}.json`);
  diagram.catch(() => {}); // Said by whoever opens it: a visitor who already has the copy never does.
  return { diagram, positions: get(`/posts/${name}.layout.json`).catch(() => null) };
}

let asked: PostFiles | null = null;
/** Asks for the files of a post while the app starts, so that the link finds them on the way. */
export const askForPost = (name: string) => { asked = download(name); };
/** `/posts/<name>.json` and, beside it, the positions of its elements: `/posts/<name>.layout.json`, which may not be there. */
export function postFiles(name: string): PostFiles {
  const files = asked ?? download(name);
  asked = null;
  return files;
}
