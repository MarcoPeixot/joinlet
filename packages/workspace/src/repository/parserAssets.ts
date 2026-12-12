/** Node side: the grammars ship with the package (or next to a compiled binary). The browser build swaps this module. */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

let manifest: { assets: { file: string; sha256: string }[] };
export async function parserAsset(file: string): Promise<Uint8Array> {
  const source = fileURLToPath(new URL('../../parsers/', import.meta.url));
  const root = existsSync(join(source,'manifest.json')) ? source : join(dirname(process.execPath),'parsers');
  manifest ??= JSON.parse(readFileSync(join(root,'manifest.json'),'utf8'));
  const bytes = readFileSync(join(root,file));
  if (manifest.assets.find(a=>a.file===file)?.sha256 !== createHash('sha256').update(bytes).digest('hex')) throw Error(`Parser asset failed integrity verification: ${file}`);
  return bytes;
}
