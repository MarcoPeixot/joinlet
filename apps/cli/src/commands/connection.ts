import { access, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { connectorOrigins, loadConnectorCredentials, readConnectorStatus } from '../../../server/src/connectorCredentials';
import type { CliArgs } from '../args';
import type { CliIo } from '../io';

export const OFFICIAL_CLOUD = 'https://app.joinlet.co';

/** The project holding `directory`: the nearest folder with `.git` or `.arch`. Never the home folder or above it. */
export async function projectRoot(directory: string): Promise<string | null> {
  const home = await realpath(homedir()).catch(() => homedir());
  for (let dir = await realpath(resolve(directory)).catch(() => resolve(directory)); dir !== home && dir !== dirname(dir); dir = dirname(dir)) {
    for (const marker of ['.git', '.arch']) {
      if (await access(join(dir, marker)).then(() => true, () => false)) return dir;
    }
  }
  return null;
}

/** `--cloud-url`, then `JOINLET_CLOUD_URL`, then where this folder is already connected, then the official service. */
export async function cloudOrigin(explicit: string | undefined, dir: string | null): Promise<string> {
  const chosen = explicit ?? process.env.JOINLET_CLOUD_URL;
  if (chosen) return chosen.replace(/\/$/, '');
  const saved = dir ? await connectorOrigins(dir) : [];
  if (saved.length > 1) throw Error(`Esta pasta já foi conectada a mais de um servidor (${saved.join(', ')}). Informe --cloud-url.`);
  return saved[0] ?? OFFICIAL_CLOUD;
}

const ago = (time: number, now: number) => {
  const seconds = Math.max(0, Math.round((now - time) / 1000));
  return seconds < 60 ? `há ${seconds} s` : seconds < 3600 ? `há ${Math.round(seconds / 60)} min` : `há ${Math.round(seconds / 3600)} h`;
};

/** `joinlet status`: which workspace this folder is connected to and whether it is being kept in sync. Exit 1 when it is not. */
export async function runStatus(args: CliArgs, io: CliIo, now = Date.now): Promise<number> {
  const dir = args.dirExplicit ? resolve(args.dir) : await projectRoot(args.dir) ?? resolve(args.dir);
  const connections = [];
  for (const origin of await connectorOrigins(dir)) {
    const credentials = await loadConnectorCredentials(origin, dir).catch(() => null);
    if (!credentials) continue;
    const status = await readConnectorStatus(origin, credentials.id);
    // The running connector reports every 10 s.
    connections.push({ origin, workspace: credentials.workspaceName, running: !!status && now() - status.seenAt < 30_000, ...status });
  }
  const running = connections.some((c) => c.running);
  if (args.json) {
    io.out(JSON.stringify({ folder: dir, connections }));
    return running ? 0 : 1;
  }
  io.out(`Pasta: ${dir}`);
  if (!connections.length) io.out('Não conectada à Cloud. Rode "joinlet connect".');
  for (const c of connections) {
    io.out(`Joinlet: ${c.origin}${c.workspace ? ` · workspace "${c.workspace}"` : ''}`);
    io.out(c.running ? 'Sincronização: rodando.' : 'Sincronização: parada. Rode "joinlet connect".');
    if (c.syncedAt) io.out(`Última sincronização: ${ago(c.syncedAt, now())}.`);
    if (c.error) io.out(`Último erro: ${c.error}`);
    if (c.proposals) io.out(`Para revisar no Joinlet: ${c.proposals} proposta(s).`);
    for (const pending of c.pending ?? []) io.out(`Pendência: ${pending}`);
  }
  return running ? 0 : 1;
}
