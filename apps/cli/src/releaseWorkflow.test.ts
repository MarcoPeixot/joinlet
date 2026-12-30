import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

interface Step { name?: string; id?: string; if?: string; run?: string; uses?: string; with?: Record<string, unknown>; env?: Record<string, string> }
interface Job {
  name?: string;
  needs?: string | string[];
  if?: string;
  'runs-on': string;
  environment?: { name: string; url?: string };
  permissions: Record<string, string>;
  steps: Step[];
}
interface Workflow { on: Record<string, unknown>; permissions: Record<string, string>; concurrency: { group: string; 'cancel-in-progress': boolean }; jobs: Record<string, Job> }

const raw = readFileSync(resolve(__dirname, '../../../.github/workflows/release.yml'), 'utf8');
const wf = parse(raw) as Workflow;
const jobs = Object.entries(wf.jobs);
const text = (value: unknown) => JSON.stringify(value);

describe('release workflow: a v* tag on main is the only way into production', () => {
  it('runs only for tags and manual runs, never for pull requests', () => {
    expect(Object.keys(wf.on).sort()).toEqual(['push', 'workflow_dispatch']);
    expect(wf.on.push).toEqual({ tags: ['v*'] });
    expect(raw).not.toMatch(/pull_request/);
  });

  it('grants nothing by default and never cancels a release in progress', () => {
    expect(wf.permissions).toEqual({});
    expect(wf.concurrency['cancel-in-progress']).toBe(false);
  });

  it('pins every action to a full commit SHA and never persists checkout credentials', () => {
    for (const [, job] of jobs) for (const step of job.steps) {
      if (!step.uses) continue;
      expect(step.uses).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
      if (step.uses.startsWith('actions/checkout@')) expect(step.with?.['persist-credentials']).toBe(false);
    }
  });

  it('never interpolates expressions into shell scripts (values reach run: only through env)', () => {
    for (const [, job] of jobs) for (const step of job.steps) if (step.run) expect(step.run, step.name).not.toContain('${{');
  });

  it('exposes production secrets only to the production environment job', () => {
    for (const [name, job] of jobs) {
      const usesSecrets = /secrets\./.test(text(job));
      if (name === 'production') {
        expect(usesSecrets).toBe(true);
        expect(job.environment?.name).toBe('production');
      } else expect(usesSecrets, name).toBe(false);
    }
  });

  it('gives write scopes only where they are needed', () => {
    const writes = jobs.flatMap(([name, job]) => Object.entries(job.permissions).filter(([, level]) => level === 'write').map(([scope]) => `${name}:${scope}`));
    expect(writes.sort()).toEqual(['image:attestations', 'image:id-token', 'image:packages', 'notes:contents']);
  });

  it('gates on the tag format, main ancestry and the exact commit\'s required checks', () => {
    const gate = text(wf.jobs.gate);
    expect(gate).toContain('git merge-base --is-ancestor');
    for (const check of ['verify', 'publication', 'performance']) expect(gate).toContain(`\\"${check}\\"`);
    expect(gate).toContain('.app.slug == \\"github-actions\\"');
  });

  it('builds once on arm64 from git archive, smokes, publishes by digest with provenance', () => {
    const image = wf.jobs.image!;
    expect(image['runs-on']).toBe('ubuntu-24.04-arm');
    const script = image.steps.map((s) => s.run ?? '').join('\n');
    expect(script).toContain('git archive "$REVISION"');
    expect(script).toContain('JOINLET_REVISION=$REVISION');
    expect(script).toContain('scripts/smoke-container.ts');
    expect(image.steps.some((s) => s.uses?.startsWith('actions/attest-build-provenance@') && s.with?.['push-to-registry'] === true)).toBe(true);
  });

  it('publishes nothing until the four packages are built and checked, and recovers an interrupted upload', () => {
    const script = (name: string) => wf.jobs[name]!.steps.map((s) => s.run ?? '').join('\n');
    expect(wf.jobs.production!.needs).toContain('connector');
    expect(wf.jobs.production!.if).toContain("needs.connector.result == 'success'");
    expect(wf.jobs.notes!.if).toContain("needs.production.result == 'success'");
    expect(wf.jobs.connector!.if).toBeUndefined();
    for (const name of ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64']) expect(script('connector')).toContain(name);
    expect(script('connector')).toContain('sha256sum -c');
    expect(script('connector')).toContain('scripts/build-connector.ts --all');
    // Only a draft this workflow left behind is deleted, never one a person wrote.
    expect(script('notes')).toContain('--json isDraft,author');
    expect(script('notes').match(/if \[\[ "\$state" == "true github-actions\[bot\]" \]\]; then[^]*?else/)?.[0]).toContain('gh release delete "$VERSION"');
    expect(script('notes').match(/gh release delete/g)).toHaveLength(1);
    expect(script('notes')).toContain('gh release upload "$VERSION" "${packages[@]}"');
    expect(script('notes')).toContain('gh release create "$VERSION" "$RUNNER_TEMP/release.json" "${packages[@]}"');
    expect(Object.keys(wf.jobs)).not.toContain('installer');
  });

  /** The notes step as written, with a `gh` that answers from the given release and records what it was asked. */
  const notes = (release: { state?: string; assets?: string[] }) => {
    const dir = mkdtempSync(join(tmpdir(), 'joinlet-notes-'));
    mkdirSync(join(dir, 'connectors'));
    writeFileSync(join(dir, 'connectors/joinlet-linux-x64.tar.gz'), '');
    writeFileSync(join(dir, 'gh'), `#!/bin/sh
echo "$*" >>"${dir}/calls"
case "$*" in
  *isDraft,author*) [ -n "$STATE" ] && echo "$STATE" ;;
  *"--json assets"*) printf '%s\\n' $ASSETS ;;
esac
`, { mode: 0o755 });
    const step = wf.jobs.notes!.steps.find((s) => s.run?.includes('gh release create'))!.run!;
    const result = spawnSync('bash', ['-c', step], { encoding: 'utf8', env: {
      PATH: `${dir}:/usr/local/bin:/usr/bin:/bin`, RUNNER_TEMP: dir, VERSION: 'v1.0.0', PRERELEASE: 'false', GITHUB_REPOSITORY: 'o/r',
      MANIFEST: '{"revision":"r","digest":"d","ci":{"run":"u"}}', STATE: release.state ?? '', ASSETS: (release.assets ?? []).join(' '),
    } });
    const calls = readFileSync(join(dir, 'calls'), 'utf8').split('\n').filter((c) => c && !c.startsWith('release view')).map((c) => c.split(' ').slice(0, 2).join(' ') + (c.includes('release.json') ? ' +json' : '') + (c.includes('joinlet-linux') ? ' +packages' : ''));
    rmSync(dir, { recursive: true, force: true });
    return { code: result.status, out: result.stdout + result.stderr, calls };
  };

  it.skipIf(process.platform === 'win32')('never ends green without a published release', () => {
    expect(notes({})).toMatchObject({ code: 0, calls: ['release create +json +packages'] });
    expect(notes({ state: 'true github-actions[bot]' })).toMatchObject({ code: 0, calls: ['release delete', 'release create +json +packages'] });
    const person = notes({ state: 'true someone' });
    expect(person).toMatchObject({ code: 1, calls: [] });
    expect(person.out).toContain('Re-run failed jobs');
    expect(notes({ state: 'false someone' })).toMatchObject({ code: 0, calls: ['release upload +json', 'release upload +packages'] });
    expect(notes({ state: 'false github-actions[bot]', assets: ['release.json', 'joinlet-linux-x64.tar.gz'] })).toMatchObject({ code: 0, calls: [] });
  });

  it('builds the same packages on pull requests, without Windows, and checks the installer after the release', () => {
    const file = (path: string) => readFileSync(resolve(__dirname, '../../..', path), 'utf8');
    expect(file('.github/workflows/ci.yml')).toContain('bun scripts/build-connector.ts --all');
    expect(file('scripts/build-connector.ts')).not.toContain('bun-windows');
    const installer = parse(file('.github/workflows/installer.yml')) as Workflow;
    expect(installer.on).toEqual({ workflow_run: { workflows: ['Release'], types: ['completed'] } });
    expect(installer.permissions).toEqual({});
    // A fork's workflow that happens to be called "Release" never starts it.
    const guard = installer.jobs.installer!.if!;
    expect(guard).toContain('github.event.workflow_run.head_repository.full_name == github.repository');
    expect(guard).toContain("github.event.workflow_run.event != 'pull_request'");
    expect(file('.github/workflows/installer.yml')).toContain('curl -fsSL https://app.joinlet.co/install.sh | sh');
  });

  it('promotes the attested digest only after the gate and the image, then publishes notes', () => {
    const production = wf.jobs.production!;
    expect(production.needs).toEqual(['gate', 'image', 'connector']);
    const script = production.steps.map((s) => s.run ?? '').join('\n');
    expect(script).toContain('gh attestation verify "oci://$IMAGE@$DIGEST"');
    expect(script).toContain('--source-digest "$REVISION"');
    expect(script).toContain('StrictHostKeyChecking=yes');
    expect(script).toMatch(/upload "\$VERSION"[\s\S]*deploy "\$VERSION"/);
    expect(wf.jobs.notes!.if).toContain("needs.production.result == 'success'");
  });
});
