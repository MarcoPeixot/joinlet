import { fileURLToPath } from 'node:url';

const shim = (name) => fileURLToPath(new URL(`../src/shims/${name}.ts`, import.meta.url));
const SHIMS = { 'node:crypto': 'nodeCrypto', 'node:path': 'nodePath', 'node:module': 'nodeModule' };

/** The repository analysis also runs in the browser: its few Node imports resolve to the stand-ins in src/shims. */
export const browserAnalysis = () => ({
  name: 'joinlet-browser-analysis',
  enforce: 'pre',
  resolveId(source, importer) {
    return Object.hasOwn(SHIMS, source) && importer?.replaceAll('\\', '/').includes('/packages/workspace/src/repository/') ? shim(SHIMS[source]) : null;
  },
});
