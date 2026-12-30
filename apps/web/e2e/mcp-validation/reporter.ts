import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter';

const out = new URL('../../../../e2e-resultado/', import.meta.url).pathname;
type Row = { id: string; fluxo: string; passos: string; conferencia: string; resultado: string; duracao_s: number; evidencia: string; observacao: string };

/** Writes e2e-resultado/testes.json; a partial run only replaces the tests it ran. */
export default class implements Reporter {
  rows = new Map<string, Row>();
  onTestEnd(test: TestCase, result: TestResult) {
    const id = test.title.split(' ')[0]!;
    const notes = [...test.annotations, ...result.annotations];
    const get = (type: string) => [...new Set(notes.filter(a => a.type === type).map(a => a.description))].join(' ');
    const failure = result.status === 'failed' || result.status === 'timedOut' ? (result.error?.message ?? '').replace(/\u001b\[[0-9;]*m/g, '').split('\n').slice(0, 6).join(' ').slice(0, 500) : '';
    const evidence = existsSync(`${out}evidencia`) ? readdirSync(`${out}evidencia`).filter(f => f === `${id}.log` || f.startsWith(`${id}.`) || f.startsWith(`${id}-`)).map(f => `e2e-resultado/evidencia/${f}`) : [];
    this.rows.set(id, {
      id, fluxo: get('fluxo') || test.title, passos: get('passos'), conferencia: get('conferencia'),
      resultado: result.status === 'passed' ? 'passou' : result.status === 'skipped' ? 'bloqueado' : 'falhou',
      duracao_s: Math.round(result.duration / 100) / 10, evidencia: evidence.join(', '),
      observacao: [get('observacao'), get('skip'), failure].filter(Boolean).join(' | '),
    });
  }
  onEnd() {
    mkdirSync(out, { recursive: true });
    const path = `${out}testes.json`;
    const before: Row[] = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : [];
    const all = new Map(before.map(r => [r.id, r]));
    for (const [id, row] of this.rows) all.set(id, row);
    writeFileSync(path, JSON.stringify([...all.values()].sort((a, b) => a.id.localeCompare(b.id)), null, 2) + '\n');
  }
}
