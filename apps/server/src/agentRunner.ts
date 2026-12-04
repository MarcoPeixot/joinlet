import { loadWorkspace } from '@strukt/workspace';
import { createFsAdapter } from '@strukt/workspace/fs';
import { execFile, spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import type { AgentTarget } from './agentSetup';

const execFileAsync = promisify(execFile);

export type PrimaryAgentId = 'claude' | 'antigravity' | 'codex' | 'opencode';

export interface LocalAgentInfo {
  id: PrimaryAgentId;
  name: string;
  installed: boolean;
  headless: boolean;
  binary: string;
  configFile: string;
  description: string;
}

export interface AgentRunResult {
  ok: boolean;
  agent: PrimaryAgentId;
  exitCode: number | null;
  diagramCount: number;
  output: string;
  error?: string;
}

const CATALOG: readonly Omit<LocalAgentInfo, 'installed'>[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    headless: true,
    binary: 'claude',
    configFile: '.mcp.json',
    description: 'Configura .mcp.json e executa via CLI local (claude -p).',
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    headless: false,
    binary: 'agy',
    configFile: '.antigravity/mcp.json',
    description: 'Configura MCP do workspace (.antigravity/mcp.json) e AGENTS.md para o agente Antigravity.',
  },
  {
    id: 'codex',
    name: 'Codex',
    headless: true,
    binary: 'codex',
    configFile: '.codex/config.toml',
    description: 'Configura .codex/config.toml e executa via CLI local (codex exec).',
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    headless: true,
    binary: 'opencode',
    configFile: 'opencode.json',
    description: 'Configura opencode.json e executa via CLI local (opencode run).',
  },
];

export function isPrimaryAgent(id: unknown): id is PrimaryAgentId {
  return id === 'claude' || id === 'antigravity' || id === 'codex' || id === 'opencode';
}

export function isAgentTarget(id: unknown): id is AgentTarget {
  return isPrimaryAgent(id) || id === 'cursor' || id === 'vscode';
}

async function defaultHasBinary(binary: string): Promise<boolean> {
  const cmd = process.platform === 'win32' ? 'where' : 'which';
  try {
    await execFileAsync(cmd, [binary], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

async function defaultPathExists(path: string): Promise<boolean> {
  return access(path).then(() => true, () => false);
}

/** Detects installed local coding agents (no shell invocation). */
export async function detectLocalAgents(
  hasBinary: (binary: string) => Promise<boolean> = defaultHasBinary,
  pathExists: (path: string) => Promise<boolean> = defaultPathExists,
): Promise<LocalAgentInfo[]> {
  return Promise.all(CATALOG.map(async (item): Promise<LocalAgentInfo> => {
    let installed = await hasBinary(item.binary);
    if (!installed && item.id === 'antigravity') {
      installed = await pathExists(join(homedir(), '.gemini', 'antigravity'))
        || (process.platform === 'darwin' && await pathExists('/Applications/Antigravity.app'));
    }
    return { ...item, installed };
  }));
}

/** Ready-to-run prompt instructing the local coding agent to map the repository into `.arch/` via Joinlet MCP. */
export function buildAgentMapPrompt(projectName: string, mcpUrl: string): string {
  return [
    `Mapeie a arquitetura real do repositório "${projectName}" usando o servidor MCP do Joinlet (${mcpUrl}).`,
    'Passos:',
    '1. Consulte `list_diagrams` e `get_architecture` para ver o estado atual de `.arch/`.',
    '2. Inspecione os módulos, serviços, APIs, bancos de dados, filas e integrações reais do repositório (não invente componentes sem arquivo-fonte).',
    '3. Crie os diagramas principais com `create_diagram` usando `presentation: "card"`, ícones semânticos, `tech`, `description` em português e `layoutRole` (`entry` / `peer` / `shared`), e organize o layout com `compose_diagram` ou `reorganize_diagram`.',
    '4. Registre evidências `path:line` de cada componente com `add_evidence`, atualize a documentação com `write_doc` e finalize com `generate_context`.',
  ].join('\n');
}

export function headlessArgsFor(agent: PrimaryAgentId, prompt: string): { binary: string; args: string[] } | null {
  if (agent === 'claude') return { binary: 'claude', args: ['-p', prompt, '--permission-mode', 'acceptEdits'] };
  if (agent === 'codex') return { binary: 'codex', args: ['exec', prompt] };
  if (agent === 'opencode') return { binary: 'opencode', args: ['run', prompt] };
  return null;
}

export interface RunAgentOptions {
  root: string;
  agent: PrimaryAgentId;
  mcpUrl: string;
  projectName?: string;
  timeoutMs?: number;
  exec?: (binary: string, args: readonly string[], cwd: string, timeoutMs: number) => Promise<{ exitCode: number | null; output: string }>;
}

function defaultExec(binary: string, args: readonly string[], cwd: string, timeoutMs: number): Promise<{ exitCode: number | null; output: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(binary, [...args], {
      cwd,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, CI: '1' },
    });
    const chunks: string[] = [];
    let total = 0;
    const cap = 12_000;
    const push = (buf: Buffer) => {
      if (total >= cap) return;
      const text = buf.toString('utf8');
      chunks.push(text.slice(0, cap - total));
      total += text.length;
    };
    child.stdout?.on('data', push);
    child.stderr?.on('data', push);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const output = chunks.join('').trim();
      resolvePromise({ exitCode: timedOut ? 124 : code, output: timedOut ? `${output}\n[tempo limite atingido]`.trim() : output });
    });
  });
}

/** Runs a supported local coding agent CLI headless against `root` and reports the resulting diagrams in `.arch/`. */
export async function runLocalAgentMap(options: RunAgentOptions): Promise<AgentRunResult> {
  const name = options.projectName?.trim() || basename(options.root) || 'Projeto';
  const prompt = buildAgentMapPrompt(name, options.mcpUrl);
  const spec = headlessArgsFor(options.agent, prompt);
  if (!spec) {
    return {
      ok: false,
      agent: options.agent,
      exitCode: null,
      diagramCount: 0,
      output: '',
      error: 'Este agente opera de forma interativa via MCP. Use o prompt pronto no seu editor/agente.',
    };
  }
  const run = options.exec ?? defaultExec;
  try {
    const { exitCode, output } = await run(spec.binary, spec.args, options.root, options.timeoutMs ?? 180_000);
    const loaded = await loadWorkspace(createFsAdapter(join(options.root, '.arch'))).catch(() => null);
    const diagramCount = loaded?.data.manifest.diagrams.length ?? 0;
    if (exitCode !== 0) {
      return {
        ok: false,
        agent: options.agent,
        exitCode,
        diagramCount,
        output,
        error: exitCode === 124
          ? `O agente ${spec.binary} atingiu o tempo limite.`
          : `O agente ${spec.binary} retornou código ${exitCode ?? 'desconhecido'}.`,
      };
    }
    return { ok: true, agent: options.agent, exitCode: 0, diagramCount, output };
  } catch (cause) {
    const err = cause as NodeJS.ErrnoException;
    const missing = err.code === 'ENOENT';
    return {
      ok: false,
      agent: options.agent,
      exitCode: null,
      diagramCount: 0,
      output: '',
      error: missing
        ? `CLI "${spec.binary}" não encontrada no PATH. Instale o agente ou use o prompt MCP manualmente.`
        : `Falha ao iniciar "${spec.binary}": ${err.message}`,
    };
  }
}
