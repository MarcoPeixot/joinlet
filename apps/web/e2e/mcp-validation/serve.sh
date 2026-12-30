#!/bin/sh
# Starts the validation instance (cloud mode, e-mail/password) on 127.0.0.1:41300 with data inside the worktree.
cd "$(dirname "$0")/../../../.."
mkdir -p e2e-data
[ -f e2e-data/key ] || (umask 077; openssl rand -hex 32 > e2e-data/key)
exec env -u NODE_ENV STRUKT_PUBLIC_URL=http://127.0.0.1:41300 PORT=41300 JOINLET_DEPLOYMENT_MODE=cloud JOINLET_OPTIONAL_LOGIN=1 \
  STRUKT_REMOTE_DB="$PWD/e2e-data/remote.sqlite" STRUKT_REMOTE_ENCRYPTION_KEY="$(cat e2e-data/key)" bun apps/web/e2e/mcp-validation/server.ts
