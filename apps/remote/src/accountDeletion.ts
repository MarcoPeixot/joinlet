import { privateValues } from './secrets';
import type { RemoteAuth } from './auth';

/**
 * Deletes an account and everything linked to it in ONE SQLite transaction: either all of it goes or none of it.
 * A new table that holds an account, workspace or connection must be added here; `accountDeletionSmoke.ts` sweeps every table.
 * What stays on purpose: `account_migrations` (schema versions, no account; deleting them would replay the migrations),
 * `records` of kind `client` and `web-flow` (agent client registrations and sign-in handshakes, nobody's data) and
 * `repository_webhooks` (GitHub delivery ids, kept to ignore repeats).
 */
export function createAccountDeletion(auth: RemoteAuth, encryptionKey: string, audit: (workspace: string, type: string) => void) {
  const db = auth.database, values = privateValues(encryptionKey);
  const list = (items: string[]) => JSON.stringify(items);
  const IN = '(SELECT value FROM json_each(?))';
  // The collaboration tables are made by the collaboration server, which may not run beside this app (tests, tools).
  const exists = (table: string) => !!db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
  // A room is named `[scope, item]` in JSON; scopes are workspace ids or GitHub repositories (any letter case).
  const ROOM = `CASE WHEN json_valid(name) THEN lower(json_extract(name, '$[0]')) END IN (SELECT lower(value) FROM json_each(?))`;
  const ids = (sql: string, ...params: (string | number)[]) => (db.query(sql).all(...params) as { id: string }[]).map(row => row.id);
  return (id: number): boolean => db.transaction(() => {
    if (!auth.accounts.get(id)) return false;
    const workspaces = ids('SELECT id FROM hosted_workspaces WHERE owner=?', id);
    const connections = ids(`SELECT id FROM repository_connections WHERE owner=? OR workspace IN ${IN}`, id, list(workspaces));
    const scopes = list([...new Set([...workspaces, ...ids('SELECT workspace AS id FROM repository_connections WHERE owner=?', id), ...ids('SELECT repo AS id FROM beta_workspaces WHERE owner=?', String(id))])]);
    const byConnection = list(connections);

    db.query(`DELETE FROM hosted_guests WHERE invite IN (SELECT id FROM hosted_invites WHERE workspace IN ${IN})`).run(scopes);
    for (const table of ['hosted_invites', 'hosted_files', 'hosted_audit', 'repository_archives']) db.query(`DELETE FROM ${table} WHERE workspace IN ${IN}`).run(scopes);
    for (const table of ['collaboration_updates', 'collaboration_rooms']) if (exists(table)) db.query(`DELETE FROM ${table} WHERE ${ROOM}`).run(scopes);
    db.query('DELETE FROM hosted_workspaces WHERE owner=?').run(id);
    db.query('DELETE FROM hosted_imports WHERE owner=?').run(id);
    db.query('DELETE FROM hosted_settings WHERE user=?').run(id);
    db.query('DELETE FROM beta_workspaces WHERE owner=?').run(String(id));

    for (const table of ['repository_jobs', 'repository_commands', 'repository_baseline', 'repository_replies', 'repository_conflicts', 'repository_discarded', 'repository_listed']) db.query(`DELETE FROM ${table} WHERE connection IN ${IN}`).run(byConnection);
    for (const table of ['repository_connections', 'repository_credentials', 'repository_oauth', 'repository_pairing']) db.query(`DELETE FROM ${table} WHERE owner=?`).run(id);
    // The cache key is a digest; only the owner's AAD opens a row's value, which tells whose it is.
    for (const row of db.query('SELECT key, value FROM repository_analysis_cache').all() as { key: string; value: string }[]) {
      try { values.open(row.value, `repository-analysis:${id}`); } catch { continue; }
      db.query('DELETE FROM repository_analysis_cache WHERE key=?').run(row.key);
    }

    auth.forgetAccountRecords(id);
    db.query('DELETE FROM accounts WHERE id=?').run(id);
    audit('system', 'account.deleted'); // the fact only: no identity, no content
    return true;
  }).immediate();
}
