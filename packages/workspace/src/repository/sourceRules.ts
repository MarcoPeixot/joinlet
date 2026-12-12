/** Which files the analysis reads and how it names their content. Pure: shared by the Node reader and the browser. */
import { createHash } from 'node:crypto';
import { validEvidencePath } from '../evidence';

/** A source file may hold a literal NUL (a key separator in a string); only text full of them is binary. */
export function sourceText(text: string): string | null {
  const nuls = text.split('\0').length - 1;
  return nuls > Math.max(8, text.length / 1000) ? null : nuls ? text.replaceAll('\0', ' ') : text;
}

export const digest = (text: string) => createHash('sha256').update(text).digest('hex');
export const SKIP = new Set(['.git', '.arch', '.codex', '.cursor', '.vscode', '.idea', 'node_modules', '.terraform', 'dist', 'build', 'coverage', '.next', '.cache', '.venv', 'venv', '__pycache__', 'vendor', 'target']);
export const sourcePath = (path: string) => validEvidencePath(path) && !/^(?:AGENTS|CLAUDE)\.md$/i.test(path) && !path.split('/').some(p => SKIP.has(p)) && !/(^|\/)(?:\.env(?:\..*)?|\.mcp\.json|\.npmrc|\.pypirc|\.netrc|credentials(?:\.[^/]*)?|id_rsa|.*\.(?:pem|key|p12|pfx|sqlite|db|log|zip|gz|map)|(?:bun|package|pnpm|yarn|Cargo)\.lock|package-lock\.json)$/.test(path);
