import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
it('persists and isolates connector pairing, projections, cloud edits and revocation with real HTTP and SQLite',()=>{
  expect(execFileSync('bun',[new URL('./repositorySmoke.ts',import.meta.url).pathname],{encoding:'utf8',timeout:30_000})).toContain('Joinlet repository smoke passed');
});

it('analyzes pinned GitHub revisions and maintains a single PR with batched, idempotent commits',()=>{
  expect(execFileSync('bun',[new URL('./repositoryGithubSmoke.ts',import.meta.url).pathname],{encoding:'utf8',timeout:30_000})).toContain('Joinlet GitHub worker smoke passed');
});

it('runs the actual paired CLI process through two-way edits, persisted restart and revocation',()=>{
  expect(execFileSync('bun',[new URL('./repositoryConnectorSmoke.ts',import.meta.url).pathname],{encoding:'utf8',timeout:120_000})).toContain('Joinlet connector process smoke passed');
},125_000);

it('never leaves a folder that is behind the Joinlet silently stuck when the connector comes back',()=>{
  expect(execFileSync('bun',[new URL('./repositoryReconnectSmoke.ts',import.meta.url).pathname],{encoding:'utf8',timeout:90_000})).toContain('1 of 1 runs passed');
},95_000);

it('keeps deleted what was deleted while the connector was off, without reading an older checkout as a deletion',()=>{
  expect(execFileSync('bun',[new URL('./repositoryOfflineDeleteSmoke.ts',import.meta.url).pathname],{encoding:'utf8',timeout:300_000})).toContain('Joinlet offline deletion smoke passed');
},305_000);

it('starts API and worker concurrently and preserves authenticated workspaces after restart',()=>{
 expect(execFileSync('bun',[new URL('./repositoryStartupSmoke.ts',import.meta.url).pathname],{encoding:'utf8',timeout:60_000})).toContain('Joinlet concurrent startup smoke passed');
},65_000);

it('authorizes `joinlet connect` in the browser, without codes, and reports it in `joinlet status`',()=>{
  expect(execFileSync('bun',[new URL('./repositoryBrowserSmoke.ts',import.meta.url).pathname],{encoding:'utf8',timeout:90_000})).toContain('Joinlet browser connect smoke passed');
},95_000);

it('explains why GitHub publication stopped, retries by itself and only reports real conflicts',()=>{
  expect(execFileSync('bun',[new URL('./repositoryPublishingSmoke.ts',import.meta.url).pathname],{encoding:'utf8',timeout:60_000})).toContain('Joinlet GitHub publishing smoke passed');
},65_000);

it('keeps what each side of a GitHub connection changed since their last common version', () => {
  expect(execFileSync('bun', [new URL('./repositorySyncSmoke.ts', import.meta.url).pathname], { encoding: 'utf8', timeout: 90_000 })).toContain('Joinlet GitHub synchronization smoke passed');
}, 95_000);

it('keeps the cost of an upload bounded by its size',()=>{
  expect(execFileSync('bun',[new URL('./repositoryCostSmoke.ts',import.meta.url).pathname],{encoding:'utf8',timeout:180_000})).toContain('Joinlet upload cost smoke passed');
},185_000);
