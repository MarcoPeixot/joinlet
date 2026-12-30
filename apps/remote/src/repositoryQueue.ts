import type { Database } from 'bun:sqlite';
import type { RepositoryStatus } from '@strukt/workspace/repository-contracts';

export interface RepositoryConnection { id: string; owner: number; workspace: string; kind: 'local' | 'github'; data: string; status: string; updated: number; version: number }
/** How every queued write starts (`JSON.stringify` of `{type:'apply',changes:[{path,text,expected}]}`). */
export const APPLY = '{"type":"apply","changes":[{"path":';
export function repositoryQueue(db: Database, now = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS repository_connections(id TEXT PRIMARY KEY, owner INTEGER NOT NULL, workspace TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, data TEXT NOT NULL, status TEXT NOT NULL, updated INTEGER NOT NULL, version INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS repository_jobs(id TEXT PRIMARY KEY, connection TEXT NOT NULL, phase TEXT NOT NULL, lease INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS repository_jobs_connection ON repository_jobs(connection,phase);
    CREATE TABLE IF NOT EXISTS repository_pairing(code TEXT PRIMARY KEY, owner INTEGER NOT NULL, workspace TEXT NOT NULL, expires INTEGER NOT NULL, version INTEGER NOT NULL, locale TEXT NOT NULL DEFAULT 'en');
    CREATE TABLE IF NOT EXISTS repository_commands(id TEXT PRIMARY KEY, connection TEXT NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL, acknowledged INTEGER NOT NULL DEFAULT 0);`);
  const hasLocale = () => (db.query('PRAGMA table_info(repository_pairing)').all() as {name:string}[]).some(column => column.name === 'locale');
  if (!hasLocale()) {
    try { db.exec("ALTER TABLE repository_pairing ADD COLUMN locale TEXT NOT NULL DEFAULT 'en'"); }
    catch (error) { if (!hasLocale()) throw error; } // Another process may have migrated the same database.
  }
  const get = (id: string) => db.query('SELECT * FROM repository_connections WHERE id=?').get(id) as RepositoryConnection | null;
  const enqueue = db.transaction((id: string) => {
    if (!get(id)) throw Error('Repository connection not found.');
    const pending = db.query("SELECT id FROM repository_jobs WHERE connection=? AND phase='queued'").get(id) as { id: string } | null;
    if (pending) return pending.id;
    const connection=get(id)!;db.query('UPDATE repository_connections SET status=? WHERE id=?').run(JSON.stringify({...JSON.parse(connection.status),phase:'queued'}),id);
    const job = crypto.randomUUID(); db.query("INSERT INTO repository_jobs(id,connection,phase,created) VALUES (?,?,'queued',?)").run(job,id,now()); return job;
  });
  const data = (id: string, command: string) => (db.query('SELECT data FROM repository_commands WHERE connection=? AND id=? AND acknowledged=0').get(id,command) as { data: string } | null)?.data;
  return {
    get,
    list: () => db.query('SELECT * FROM repository_connections ORDER BY updated').all() as RepositoryConnection[],
    forWorkspace: (workspace: string) => db.query('SELECT * FROM repository_connections WHERE workspace=?').get(workspace) as RepositoryConnection | null,
    put(c: RepositoryConnection) { db.query('INSERT INTO repository_connections(id,owner,workspace,kind,data,status,updated,version) VALUES (?,?,?,?,?,?,?,?)').run(c.id,c.owner,c.workspace,c.kind,c.data,c.status,c.updated,c.version); },
    update(id: string, status: Partial<RepositoryStatus>) {
      const c=get(id); if (!c) return;
      // What arrives is merged into what is stored, so the result is what has to stay bounded, not one request.
      const merged=JSON.stringify({...JSON.parse(c.status),...status});
      if(merged.length>2_000_000)throw Error('Connector status is too large.');
      db.query('UPDATE repository_connections SET status=?, updated=? WHERE id=?').run(merged,now(),id);
    },
    enqueue,
    pending: (id:string) => (db.query("SELECT COUNT(*) AS n FROM repository_jobs WHERE connection=? AND phase IN ('queued','running')").get(id) as {n:number}).n,
    claim: db.transaction(() => {
      db.query("UPDATE repository_jobs SET phase='queued',lease=0 WHERE phase='running' AND lease<?").run(now());
      const job=db.query("SELECT j.id,j.connection FROM repository_jobs j JOIN repository_connections c ON c.id=j.connection WHERE c.kind='github' AND j.phase='queued' AND NOT EXISTS (SELECT 1 FROM repository_jobs r WHERE r.connection=j.connection AND r.phase='running') ORDER BY j.created LIMIT 1").get() as {id:string;connection:string}|null;
      if (!job) return null;
      db.query("UPDATE repository_jobs SET phase='running',lease=?,attempts=attempts+1 WHERE id=?").run(now()+300_000,job.id); return job;
    }),
    renew(id: string) { db.query("UPDATE repository_jobs SET lease=? WHERE id=? AND phase='running'").run(now()+300_000,id); },
    finish(id: string, phase: string) { db.query('UPDATE repository_jobs SET phase=?,lease=0 WHERE id=?').run(phase,id); },
    command(id: string, data: unknown) { const key=crypto.randomUUID(); db.query('INSERT INTO repository_commands(id,connection,data,created) VALUES (?,?,?,?)').run(key,id,JSON.stringify(data),now()); return key; },
    /**
     * What one poll takes: the oldest commands, up to about 8 MB and always at least one; the rest is not loaded.
     * `through` is the creation time of the last one taken when something stayed behind, `null` when all went.
     */
    commands(id: string) {
      const rows=db.query('SELECT id,created,length(CAST(data AS BLOB)) AS bytes FROM repository_commands WHERE connection=? AND acknowledged=0 ORDER BY created,rowid LIMIT 101').all(id) as {id:string;created:number;bytes:number}[];
      let total=0;
      const taken=rows.slice(0,100).filter((row,index)=>(total+=row.bytes)<=8_000_000||!index);
      return {list:taken.map(row=>({id:row.id,data:data(id,row.id)!})),through:taken.length<rows.length?taken.at(-1)!.created:null};
    },
    data,
    /**
     * Every write waiting, oldest first, with its file, read from how the command starts: no text is loaded. Each
     * command the Joinlet queues carries one file.
     */
    writes: (id: string) => (db.query(`SELECT id,created,substr(data,1,instr(data,',"text":')-1) AS head FROM repository_commands WHERE connection=? AND acknowledged=0 AND substr(data,1,${APPLY.length})='${APPLY}' ORDER BY created,rowid`).all(id) as {id:string;created:number;head:string}[])
      .map(({id,created,head})=>({id,created,path:JSON.parse(head.slice(APPLY.length)) as string})),
    /** The same, for one file. */
    writesFor: (id: string, path: string) => db.query('SELECT id,created FROM repository_commands WHERE connection=?1 AND acknowledged=0 AND substr(data,1,length(?2))=?2 ORDER BY created,rowid').all(id,`${APPLY}${JSON.stringify(path)},"text":`) as {id:string;created:number}[],
    ack(id: string, command: string) { db.query('DELETE FROM repository_commands WHERE connection=? AND id=?').run(id,command); },
    remove: db.transaction((id: string) => { db.query('DELETE FROM repository_jobs WHERE connection=?').run(id);db.query('DELETE FROM repository_commands WHERE connection=?').run(id); db.query('DELETE FROM repository_connections WHERE id=?').run(id); }),
  };
}
