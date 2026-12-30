import { configureRuntimeDatabase } from './database';
import { BetaLimitError } from '@strukt/workspace';
import type { StorageAdapter } from '@strukt/workspace';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { Database } from 'bun:sqlite';
import { COLLAB_CLOSE_BUSY, COLLAB_ERROR, COLLAB_WORKSPACE_FULL, CollaborationBusy, CollaborationRefusal, ROOM_LIMITS, collaborationPacket, collaborationRoomName, createCollaborationRooms, createCollaborationStore } from '@strukt/workspace/collaboration';
import { createSqliteCollaborationPersistence } from '@strukt/workspace/collaboration-sqlite';
import { WebSocketServer } from 'ws';
import type { RawData } from 'ws';
import type { RemoteAuthOptions } from './auth';
import { openGithubWorkspace } from './githubWorkspace';
import { HostedError } from './hostedStore';
import { projectionDelay } from './projectionDelay';
import type { createRemoteAuth } from './auth';
import type { HostedBackend } from './hosted';
import { errorInfo, logEvent } from './requestLog';

/** Live connections of one account at once: each may hold a whole room's state in its send buffer. */
export const ACCOUNT_SOCKETS = 500;
/** Guests of an account: what one of them may hold, and what stays for the owner whatever they all do. */
export const GUEST_SOCKETS = 50;
export const OWNER_SOCKETS = 100;
const TOO_MANY_TABS = 'Há abas e convidados demais conectados nesta conta. Feche algumas: a conexão volta sozinha. Nada foi perdido. / Too many tabs and guests are connected on this account. Close some: the connection comes back by itself. Nothing was lost.';

const vanishedWorkspace = (repo: string): StorageAdapter => ({
  kind: 'folder', label: `Joinlet: ${repo}`, read: async () => null, list: async () => [],
  write: async () => { throw new HostedError(404, 'Workspace not found.'); },
  remove: async () => { throw new HostedError(404, 'Workspace not found.'); },
});

export function createRemoteCollaboration(
  options: RemoteAuthOptions,
  auth: ReturnType<typeof createRemoteAuth>,
  hosted?: HostedBackend,
  onGithubChanged?: (listener: (repo: string, path: string) => void) => () => void,
) {
  const db = new Database(options.databasePath, { create: true });
  configureRuntimeDatabase(db);
  const persistence = createSqliteCollaborationPersistence(db);
  const grants = new Map<string, NonNullable<ReturnType<typeof auth.browserGrant>>>();
  let publishingProjection=false;
  const githubAccounts = new Map<string, string>();
  const sessions = new Map<string, number>();
  /** Rooms and connections of a Cloud workspace count for its owner, whoever is in it. */
  const accountOf = (scope: string): string => {
    if (scope.startsWith('cloud:') && hosted) {
      try { return `account:${hosted.store.owner(scope)}`; } catch { return scope; }
    }
    return githubAccounts.get(scope) ?? scope;
  };
  const watchedRooms=new Map<string,{workspace:string;revision:number;peers:number;lastActive:number}>();
  let rooms: ReturnType<typeof createCollaborationRooms>;
  // The room hands over the same error the store just reported: one line for it.
  const reported = new WeakSet<object>();
  const saveFailed = (error: unknown, during: 'edit' | 'projection') => {
    if (typeof error === 'object' && error) { if (reported.has(error)) return; reported.add(error); }
    const info = errorInfo(error);
    logEvent(`save ${during} ${Object.values(info).join(' ')}`, { event: 'collaboration_save_failed', during, ...info }, true);
  };
  const store = createCollaborationStore({
    persistence,
    async adapter(repo) {
      if (repo.startsWith('cloud:') && hosted) {
        try { return hosted.store.adapter(repo); }
        // The account that owned this workspace was deleted: every file reads as gone, so the room is dropped (not
        // projected, not kept) instead of failing to release forever, and nothing is written back.
        catch (error) { if (error instanceof HostedError && error.status === 404) return vanishedWorkspace(repo); throw error; }
      }
      const grant = grants.get(repo);
      if (!grant) throw new Error('Sessão do repositório indisponível.');
      // Accepted Yjs updates can still need projection after the browser changes source.
      const github = await auth.githubForGrant(grant, true);
      return openGithubWorkspace({ ...github, userId: 0, fetch: options.fetch });
    },
    // A full workspace is the one failure the person can solve: it is told apart from the ones a retry solves.
    onError: (room, error) => { saveFailed(error, 'projection'); void rooms.error(room, error instanceof HostedError && error.code === 'workspace_full' ? new CollaborationRefusal(COLLAB_WORKSPACE_FULL) : error); },
    onProjected: (room,paths) => {
      void rooms.projected(room);
      if(!hosted||!paths.length)return;
      const watched=watchedRooms.get(room);if(!watched)return;
      publishingProjection=true;try{for(const path of paths)hosted.notify(watched.workspace,path);}finally{publishingProjection=false;}
    },
    onGone: (room) => void rooms.gone(room),
    // Room and element ids carry titles: only how many and of which kind.
    onRepair: (_room, repairs) => logEvent('repair', { event: 'collaboration_repair', repairs: repairs.length, kinds: [...new Set(repairs.map((repair) => repair.kind))] }),
    delayMs: projectionDelay,
    limits: { ...ROOM_LIMITS, owner: accountOf },
  });
  rooms = createCollaborationRooms(store, (error) => saveFailed(error, 'edit'));
  hosted?.onSeal((workspace, item) => rooms.seal(collaborationRoomName(workspace, item)));
  const projectExternal = (workspace: string, path: string) => {
    const diagram=/^diagrams\/([A-Za-z0-9_-]+)\.(?:strukt|layout)\.json$/.exec(path);
    const doc=/^docs\/([A-Za-z0-9_-]+)\.md$/.exec(path);
    const item=diagram?`diagram:${diagram[1]}`:doc?`doc:${doc[1]}`:null;
    if(item)store.project(collaborationRoomName(workspace,item));
  };
  hosted?.onChanged((workspace, path) => {
    if (!publishingProjection) projectExternal(workspace, path);
  });
  onGithubChanged?.(projectExternal);
  hosted?.onRead((workspace) => rooms.flush(workspace));
  const reconcile=setInterval(()=>{if(!hosted)return;for(const[room,state]of watchedRooms){if(state.peers===0&&Date.now()-state.lastActive>120_000){watchedRooms.delete(room);continue;}let revision:number;try{revision=hosted.store.revision(state.workspace);}catch{watchedRooms.delete(room);continue;}/* the workspace was deleted with its account */if(revision!==state.revision){state.revision=revision;store.project(room);}}},1000);reconcile.unref();
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1_000_000 });
  const accessChecks=new Map<import('ws').WebSocket,()=>boolean>();
  hosted?.onAccessChanged(()=>{for(const [socket,valid]of accessChecks)if(!valid())socket.close(4401);});
  let shuttingDown = false;
  const allowedOrigin = new URL(options.publicUrl).origin;

  // 1000, 1001 and 1005 are ordinary endings (tab closed or moved on); during shutdown every socket is cut.
  function logClose(code: number, durationMs: number, error: unknown): void {
    if (shuttingDown || [1000, 1001, 1005].includes(code)) return;
    // Codes are the client's to choose, so they share the ordinary budget; a fault of ours does not.
    const ours = error !== undefined && !(error instanceof CollaborationRefusal);
    const info = error === undefined ? {} : errorInfo(error);
    logEvent(`ws ${code} ${Object.values(info).join(' ')}`, { event: 'live_connection_closed', route: '/api/collaboration', code, durationMs: Math.round(durationMs), requestId: randomUUID(), ...info }, ours);
  }

  function reject(socket: Duplex, status: number): void {
    socket.end(`HTTP/1.1 ${status} ${status === 401 ? 'Unauthorized' : 'Forbidden'}\r\nConnection: close\r\n\r\n`);
  }

  async function upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    try {
      if (shuttingDown) return reject(socket, 503);
      const url = new URL(request.url ?? '', options.publicUrl);
      if (url.pathname !== '/api/collaboration') return reject(socket, 403);
      if (options.siteUrl && request.headers.host?.toLowerCase() !== new URL(options.publicUrl).host) return reject(socket, 403);
      if (request.headers.origin !== allowedOrigin) return reject(socket, 403);
      const requestedRepo = url.searchParams.get('repo') ?? undefined;
      const cloud = hosted?.context(request.headers.cookie, requestedRepo?.startsWith('cloud:') ? requestedRepo : undefined);
      const grant = auth.browserAccess(request.headers.cookie);
      if ((!cloud && !grant) || url.searchParams.get('repo') !== (cloud?.workspace ?? grant?.repo)) return reject(socket, 401);
      const github = cloud ? null : await auth.githubForGrant(grant!);
      const scope = cloud?.workspace ?? grant!.repo;
      const member = cloud?.member ?? String(github!.userId);
      const valid = () => {
        if (cloud) return cloud.valid();
        const current = auth.browserAccess(request.headers.cookie);
        return current?.repo === grant?.repo && current?.githubSession === grant?.githubSession;
      };
      const presence = auth.beta.presence(scope);
      if(cloud)hosted!.store.touch(cloud);else presence.touch(member);
      const room = collaborationRoomName(scope, `${url.searchParams.get('kind')}:${url.searchParams.get('slug')}`);
      if (grant && !cloud) { grants.set(scope, grant); githubAccounts.set(scope, `github:${github!.userId}`); }
      sockets.handleUpgrade(request, socket, head, (websocket) => {
        accessChecks.set(websocket,valid);
        if(cloud&&hosted){const current=watchedRooms.get(room);if(current)current.peers++;else watchedRooms.set(room,{workspace:scope,revision:hosted.store.revision(scope),peers:1,lastActive:Date.now()});}
        const heartbeat = setInterval(() => {
          try { if (!valid()) { websocket.close(4401); return; } if(cloud)hosted!.store.touch(cloud);else presence.touch(member); }
          catch { websocket.close(4429, 'Beta participant limit reached.'); }
        }, 15_000);
        heartbeat.unref();
        const opened = performance.now();
        let failure: unknown;
        const failed = (error: unknown) => { failure = error; websocket.close(error instanceof CollaborationBusy ? COLLAB_CLOSE_BUSY : 1011); };
        const peer = {
          id: randomUUID(),
          readOnly: cloud ? cloud.role !== 'edit' : false,
          send: (packet: Uint8Array) => { if (websocket.bufferedAmount > 2_000_000) websocket.close(1013); else websocket.send(packet); },
          close: (code: number) => websocket.close(code),
        };
        const account = accountOf(scope);
        const limits: [string, number][] = [[account, ACCOUNT_SOCKETS]];
        if (cloud && !cloud.owner) limits.push([`${account} guests`, ACCOUNT_SOCKETS - OWNER_SOCKETS], [`${account} ${member}`, GUEST_SOCKETS]);
        // Only admitted connections count: a refused one that never finishes closing must not hold a place.
        const full = limits.some(([key, limit]) => (sessions.get(key) ?? 0) >= limit);
        if (!full) {
          for (const [key] of limits) sessions.set(key, (sessions.get(key) ?? 0) + 1);
          websocket.once('close', () => { for (const [key] of limits) { const left = sessions.get(key)! - 1; if (left) sessions.set(key, left); else sessions.delete(key); } });
        }
        const joined = full
          ? (peer.send(collaborationPacket(COLLAB_ERROR, new TextEncoder().encode(TOO_MANY_TABS))), Promise.reject(new CollaborationBusy(TOO_MANY_TABS)))
          : rooms.join(room, peer);
        void joined.then(() => {
          websocket.on('message', (data: RawData, isBinary: boolean) => {
            if (!valid()) return websocket.close(4401);
            if (!isBinary) return websocket.close(1003);
            rooms.receive(room, peer, new Uint8Array(data as Buffer)).catch(failed);
          });
        }).catch(failed);
        websocket.on('close', (code: number) => { logClose(code, performance.now() - opened, failure); clearInterval(heartbeat); accessChecks.delete(websocket); const watched=watchedRooms.get(room);if(watched){watched.peers--;watched.lastActive=Date.now();} rooms.leave(room, peer).catch((error: unknown) => saveFailed(error, 'projection')); });
      });
    } catch (error) {
      const status = error instanceof BetaLimitError ? 429 : 403;
      // Refusals are expected; anything else is a fault of ours that the client only sees as a refusal.
      if (!(error instanceof BetaLimitError || error instanceof HostedError)) {
        const info = errorInfo(error);
        logEvent(`upgrade ${Object.values(info).join(' ')}`, { event: 'live_connection_refused', route: '/api/collaboration', status, ...info }, true);
      }
      reject(socket, status);
    }
  }

  return { upgrade, async shutdown() {
    shuttingDown = true;clearInterval(reconcile);
    try { await rooms.shutdown(); }
    finally {
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
      grants.clear();
      watchedRooms.clear();db.close();
    }
  } };
}
