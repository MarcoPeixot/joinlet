// The hosted service exactly as apps/remote/src/main.ts runs it, but bound to loopback for the validation.
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createRemoteApp } from '../../../remote/src/app';
import { createRemoteCollaboration } from '../../../remote/src/collaboration';
import { remoteConfig } from '../../../remote/src/config';

const options = remoteConfig(process.env);
await mkdir(dirname(options.databasePath), { recursive: true, mode: 0o700 });
const { app, auth, hosted, onGithubChanged, drain } = createRemoteApp(options);
const collaboration = createRemoteCollaboration(options, auth, hosted, onGithubChanged);
const server = app.listen(options.port, '127.0.0.1', () => console.log(`e2e joinlet on ${options.port}`));
server.on('upgrade', (request, socket, head) => void collaboration.upgrade(request, socket, head));
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, async () => {
  drain(); server.close(); await collaboration.shutdown().catch(() => {}); auth.close(); process.exit(0);
});
