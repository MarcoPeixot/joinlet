import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, openSync } from 'node:fs';
import { test, expect, meta, note, log, setup, connect, files, manifest, missing, sql, openApp, shot, ORIGIN, ROOT, http } from './helpers';

const AFTER = 'Banco depois da rajada: cada escrita aceita tem de estar lá, e o manifesto sem itens sem arquivo.';

const serverPid = () => Number(execFileSync('lsof', ['-nP', '-tiTCP:41300', '-sTCP:LISTEN']).toString().trim().split('\n')[0]);
function startServer() {
  const out = openSync(`${ROOT}e2e-data/server.log`, 'a');
  const child = spawn(`${ROOT}apps/web/e2e/mcp-validation/serve.sh`, { detached: true, stdio: ['ignore', out, out] });
  child.unref();
}
const up = () => expect.poll(() => fetch(`${ORIGIN}/ready`).then(r => r.ok, () => false), { timeout: 30_000 }).toBe(true);

test('S01 120 edições seguidas no mesmo diagrama', async () => {
  meta('Muitas edições seguidas', '120 apply_ops em sequência', AFTER);
  const { ws, agent } = await setup();
  await agent.ok('create_diagram', { title: 'Longo', ops: [{ op: 'add_node', id: 'N0' }] });
  const times: number[] = [];
  for (let i = 1; i <= 120; i++) times.push((await agent.ok('apply_ops', { diagram: 'longo', summary: `n${i}`, ops: [{ op: 'add_node', id: `N${i}` }] })).ms);
  const model = files(ws)['diagrams/longo.strukt.json']!;
  for (let i = 0; i <= 120; i++) expect(model).toContain(`"N${i}"`);
  const avg = (a: number[]) => Math.round(a.reduce((s, x) => s + x, 0) / a.length);
  note(`Média das 20 primeiras ${avg(times.slice(0, 20))} ms, das 20 últimas ${avg(times.slice(-20))} ms, pior ${Math.max(...times)} ms.`);
});

test('S02 20 documentos criados ao mesmo tempo (subagentes em paralelo)', async () => {
  meta('Várias escritas simultâneas', '20 write_doc em paralelo', AFTER);
  const { ws, agent } = await setup();
  await agent.ok('generate_context');
  const replies = await Promise.all(Array.from({ length: 20 }, (_, i) => agent.call('write_doc', { title: `Par ${i}`, markdown: `# ${i}` })));
  const failed = replies.filter(r => r.error);
  const listed = manifest(ws).docs.length, stored = Object.keys(files(ws)).filter(p => p.startsWith('docs/')).length;
  note(`Aceitas ${20 - failed.length}/20; no manifesto ${listed}; arquivos ${stored}; erro típico: "${failed[0]?.text.slice(0, 160) ?? '-'}".`);
  expect(missing(ws)).toEqual([]);
  expect(listed).toBe(20 - failed.length);
  expect(failed.map(f => f.text)).toEqual([]);
});

test('S03 dois agentes editando o mesmo diagrama ao mesmo tempo', async () => {
  meta('Duas sessões do agente (ou duas pessoas com agentes)', 'dois clientes, 15 rodadas de apply_ops simultâneos', AFTER);
  const { ws, agent } = await setup();
  await agent.ok('create_diagram', { title: 'Dois', ops: [{ op: 'add_node', id: 'Base' }] });
  const other = await connect(agent.tokens);
  const accepted: string[] = []; const errors: string[] = [];
  for (let i = 0; i < 15; i++) await Promise.all([agent, other].map(async (a, k) => {
    const id = `${k ? 'B' : 'A'}${i}`;
    const r = await a.call('apply_ops', { diagram: 'dois', summary: id, ops: [{ op: 'add_node', id }] });
    if (r.error) errors.push(r.text); else accepted.push(id);
  }));
  const model = files(ws)['diagrams/dois.strukt.json']!;
  const lost = accepted.filter(id => !model.includes(`"${id}"`));
  note(`Aceitas ${accepted.length}/30; aceitas e perdidas: ${lost.join(',') || 'nenhuma'}; erros: ${errors.length} ("${errors[0]?.slice(0, 120) ?? ''}").`);
  expect(lost).toEqual([]);
  expect(errors).toEqual([]);
});

test('S04 cliente desiste no meio da escrita', async () => {
  meta('Queda da conexão do agente durante a gravação', 'disparar escritas e abortar a requisição em tempos diferentes; conferir consistência; escrever de novo', AFTER);
  const { ws, agent } = await setup();
  await agent.ok('generate_context');
  for (const [i, ms] of [1, 3, 6, 10, 20].entries()) {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'write_doc', arguments: { title: `Corte ${i}`, markdown: 'x'.repeat(150_000) } } });
    await http('/mcp', { method: 'POST', body, signal: AbortSignal.timeout(ms), headers: { authorization: `Bearer ${agent.tokens.access_token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' } }).catch(e => log('abort', ms, e.name));
  }
  await new Promise(r => setTimeout(r, 2000));
  expect(missing(ws)).toEqual([]);
  for (const [path, text] of Object.entries(files(ws)).filter(([p]) => p.startsWith('docs/'))) expect(text.length, path).toBe(150_000);
  note(`Documentos gravados apesar do corte: ${manifest(ws).docs.length}/5 (o agente não sabe quais; repetir cria cópias).`);
  await agent.ok('write_doc', { title: 'Depois', markdown: 'ok' });
});

test('S05 servidor morto no meio de uma rajada de escritas', async () => {
  meta('Queda do servidor (kill -9) durante gravações', 'rajada; kill -9; subir de novo; conferir; agente continua com o mesmo token', AFTER);
  const { ws, agent } = await setup();
  await agent.ok('generate_context');
  const done: string[] = [];
  const burst = (async () => {
    for (let i = 0; i < 200; i++) {
      const r = await agent.call('write_doc', { title: `Queda ${i}`, markdown: `# ${i}` });
      if (r.error) return r.text;
      done.push(`docs/queda-${i}.md`);
    }
    return '';
  })();
  await expect.poll(() => done.length).toBeGreaterThan(15);
  process.kill(serverPid(), 'SIGKILL');
  const error = await burst;
  startServer(); await up();
  const all = files(ws);
  expect(done.filter(p => !(p in all))).toEqual([]);
  expect(missing(ws)).toEqual([]);
  await agent.ok('write_doc', { title: 'Depois da queda', markdown: 'ok' });
  note(`${done.length} escritas confirmadas, todas presentes. Erro visto pelo agente na queda: "${error.slice(0, 160)}".`);
});

test('S06 servidor reiniciado com o app aberto e a pessoa digitando', async ({ page }) => {
  meta('Deploy/reinício no meio da edição', 'digitar; reiniciar o serviço; continuar digitando; F5', 'Banco e tela depois do reinício.');
  const { account, ws, agent } = await setup();
  await agent.ok('write_doc', { title: 'Plano', markdown: '# Plano\n\nbase\n' });
  await openApp(page, account);
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Plano', exact: true }).click();
  const editor = page.locator('.cm-content').first();
  await expect(editor).toContainText('base');
  await editor.click(); await page.keyboard.press('Meta+ArrowDown');
  await page.keyboard.type('UM ');
  await page.waitForTimeout(2500);
  process.kill(serverPid(), 'SIGTERM');
  await expect.poll(() => fetch(`${ORIGIN}/ready`).then(() => true, () => false), { timeout: 30_000 }).toBe(false);
  await page.keyboard.type('DOIS ');
  await shot(page, '-fora');
  startServer(); await up();
  await page.keyboard.type('TRES');
  await page.waitForTimeout(20_000);
  await shot(page, '-depois');
  const screen = await editor.innerText();
  const status = (await page.locator('body').innerText()).match(/[^\n]*(salv|Tentar|conex|reconect)[^\n]*/gi)?.join(' / ') ?? '(nenhum aviso)';
  note(`Na tela: ${JSON.stringify(screen.slice(-40))}; no banco: ${JSON.stringify(files(ws)['docs/plano.md']!.slice(-40))}; aviso: ${status}.`);
  await expect.poll(() => files(ws)['docs/plano.md'], { timeout: 60_000 }).toContain('UM DOIS TRES');
  await page.reload();
  await expect(editor).toContainText('UM DOIS TRES');
  await agent.ok('get_doc', { slug: 'plano' });
});

test('S07 rede lenta (200 ms por requisição, Brasil→Alemanha): abrir o workspace', async ({ page }) => {
  meta('Lentidão percebida pelo dono', 'workspace com 14 docs e 8 diagramas; atrasar cada requisição em 200 ms; F5 e medir', 'Cronômetro até a barra lateral e até o conteúdo do documento; contagem de requisições.');
  const { account, agent } = await setup();
  for (let i = 1; i <= 14; i++) await agent.ok('write_doc', { title: `Documento ${i}`, markdown: `# Documento ${i}\n\ntexto` });
  for (let i = 1; i <= 8; i++) await agent.ok('create_diagram', { title: `Diagrama ${i}`, ops: [{ op: 'add_node', id: 'A' }] });
  await openApp(page, account);
  let requests = 0;
  await page.route('**/*', async route => { requests++; await new Promise(r => setTimeout(r, 200)); await route.continue(); });
  let at = Date.now();
  await page.reload();
  await expect(page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Documento 14', exact: true })).toBeVisible({ timeout: 60_000 });
  const sidebar = Date.now() - at, initial = requests;
  at = Date.now();
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Documento 3', exact: true }).click();
  await expect(page.locator('.cm-content').first()).toContainText('texto', { timeout: 60_000 });
  note(`Recarregar até a barra lateral: ${(sidebar / 1000).toFixed(1)} s (${initial} requisições); abrir um documento: ${((Date.now() - at) / 1000).toFixed(1)} s.`);
  await page.unroute('**/*');
  expect(sidebar).toBeLessThan(8000);
});

test('S08 limite de tamanho do workspace: o erro diz o que fazer', async () => {
  meta('Workspace cheio (25 MB)', 'encher o banco até perto do limite pelo serviço; escrever mais', 'Texto do erro e banco.');
  const { ws, agent } = await setup();
  // Filled directly in the database: 25 MB through the agent would take hundreds of calls.
  sql(db => { const put = db.prepare('INSERT INTO hosted_files(workspace,path,text) VALUES (?,?,?)'); for (let i = 0; i < 27; i++) put.run(ws, `context/pad-${i}.txt`, 'x'.repeat(970_000)); }, true);
  const r = await agent.call('write_doc', { title: 'Mais um', markdown: 'x'.repeat(190_000) });
  note(`Erro: "${r.text.slice(0, 200)}". Gravado mesmo assim: ${'docs/mais-um.md' in files(ws)}.`);
  expect(r.error).toBe(true);
  expect(r.text).toMatch(/limit|limite/i);
  expect(missing(ws)).toEqual([]);
});
