import { execFileSync } from "node:child_process";
import { it, expect } from "vitest";
it('migrates existing accounts to multiple isolated Cloud workspaces',()=>{
  expect(execFileSync('bun',[new URL('./hostedWorkspacesSmoke.ts',import.meta.url).pathname],{encoding:'utf8',timeout:30_000})).toContain('Joinlet multiple workspaces smoke passed');
},35_000);
it('lets a signed-in owner authorize a local agent on one Cloud workspace over MCP',()=>{
  expect(execFileSync('bun',[new URL('./cloudMcpSmoke.ts',import.meta.url).pathname],{encoding:'utf8',timeout:30_000})).toContain('Joinlet Cloud MCP smoke passed');
},35_000);
it('lets every tab of a team in, and turns away only an absurd number of connections',()=>{
  expect(execFileSync('bun',[new URL('./roomLimitSmoke.ts',import.meta.url).pathname],{encoding:'utf8',timeout:60_000})).toContain('Joinlet room limit smoke passed');
},70_000);
it('limits what an agent may do, lists it, ends it and survives two windows renewing at once',()=>{
  expect(execFileSync('bun',[new URL('./agentAccessSmoke.ts',import.meta.url).pathname],{encoding:'utf8',timeout:30_000})).toContain('Joinlet agent access smoke passed');
},35_000);
it.each(["cloud", "self-hosted"])("%s: isolates hosted accounts and providers, enforces invitations, syncs real sockets and restores a snapshot", (mode) => {
  const output = execFileSync(
    "bun",
    [new URL("./hostedSmoke.ts", import.meta.url).pathname],
    { encoding: "utf8", timeout: 45_000, env: { ...process.env, JOINLET_SMOKE_MODE: mode } },
  );
  expect(output).toContain("Joinlet hosted smoke passed:");
}, 50_000);
it('says the limit, the usage and the largest files when a workspace is full',()=>{
  expect(execFileSync('bun',[new URL('./storageFullSmoke.ts',import.meta.url).pathname],{encoding:'utf8',timeout:30_000})).toContain('Joinlet storage full smoke passed');
},35_000);
