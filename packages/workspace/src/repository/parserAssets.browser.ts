/** Browser side of the analysis grammars: the same files the server reads, fetched as hashed build assets. */
export async function parserAsset(file: string): Promise<Uint8Array> {
  const response = await fetch(new URL(`../../parsers/${file.replace(/\.wasm$/, '')}.wasm`, import.meta.url));
  if (!response.ok) throw Error(`Parser asset failed to load: ${file}`);
  return new Uint8Array(await response.arrayBuffer());
}
