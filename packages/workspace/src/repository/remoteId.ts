/**
 * What makes two folders the same project: the address of their Git `origin`, reduced to host and path and hashed, so
 * neither credentials nor the address itself are stored. Runs in the browser and on the computer.
 */
export async function remoteIdentity(url: string): Promise<string | null> {
  const value = url.trim();
  const scp = /^(?:[^@/]+@)?([^/:]{2,}):(?!\/\/)(.+)$/.exec(value);
  const full = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(value);
  const [, host, path] = full ?? scp ?? [];
  // A local path or file:// remote says nothing across computers.
  if (!host || !path || /^file:/i.test(value)) return null;
  const key = `${host}/${path.replace(/\/+$/, '').replace(/\.git$/i, '')}`.toLowerCase();
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The `origin` address in the text of a `.git/config`. */
export function originUrl(config: string): string | null {
  let origin = false;
  for (const line of config.split('\n')) {
    const section = /^\s*\[(.+)\]\s*$/.exec(line);
    if (section) origin = section[1] === 'remote "origin"';
    else if (origin) { const url = /^\s*url\s*=\s*(.+?)\s*$/.exec(line); if (url) return url[1]!; }
  }
  return null;
}
