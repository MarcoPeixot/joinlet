/** Browser stand-in for the part of node:path (posix) the repository analysis uses. */
function normalize(path: string): string {
  if (!path) return '.';
  const absolute = path.startsWith('/'), trailing = path.endsWith('/');
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part !== '..') out.push(part);
    else if (out.length && out.at(-1) !== '..') out.pop();
    else if (!absolute) out.push('..');
  }
  let result = out.join('/');
  if (!result && !absolute) result = '.';
  if (result && trailing) result += '/';
  return (absolute ? '/' : '') + result;
}
const join = (...parts: string[]) => normalize(parts.filter(Boolean).join('/'));
const trim = (path: string) => path.replace(/(?!^)\/+$/, '');
function dirname(path: string): string {
  const value = trim(path), at = value.lastIndexOf('/');
  return at < 0 ? '.' : at === 0 ? '/' : value.slice(0, at);
}
function basename(path: string, suffix?: string): string {
  const value = trim(path), name = value.slice(value.lastIndexOf('/') + 1);
  return suffix && name !== suffix && name.endsWith(suffix) ? name.slice(0, -suffix.length) : name;
}
export function extname(path: string): string {
  const name = basename(path), at = name.lastIndexOf('.');
  return at <= 0 || name === '..' ? '' : name.slice(at);
}
export const posix = { normalize, join, dirname, basename, extname };
