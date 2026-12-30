// Real requests in Portuguese to the real Claude Code, cheapest model, connected only to this instance.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, meta, note, log, setup, files, manifest, missing, sql, ROOT, ORIGIN } from './helpers';

const MODEL = process.env.E2E_CLAUDE_MODEL ?? 'haiku';
type Ctx = Awaited<ReturnType<typeof setup>>;
type Run = { reply: string; calls: string[]; errors: string[]; seconds: number; turns: number; cost: number; readKB: number };

async function ask(ctx: Ctx, prompt: string, extra: { cwd?: string; tools?: string } = {}): Promise<Run> {
  const cwd = extra.cwd ?? join(ROOT, 'e2e-data/agent', test.info().title.split(' ')[0]!);
  mkdirSync(cwd, { recursive: true });
  const config = join(ROOT, 'e2e-data/agent', `${test.info().title.split(' ')[0]}.mcp.json`);
  writeFileSync(config, JSON.stringify({ mcpServers: { joinlet: { type: 'http', url: `${ORIGIN}/mcp`, headers: { Authorization: `Bearer ${ctx.agent.tokens.access_token}` } } } }), { mode: 0o600 });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ORCA_)/.test(k))) as Record<string, string>;
  const args = ['-p', prompt, '--model', MODEL, '--mcp-config', config, '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence',
    '--disable-slash-commands', '--tools', extra.tools ?? '', '--allowedTools', ['mcp__joinlet', extra.tools].filter(Boolean).join(','), '--output-format', 'stream-json', '--verbose'];
  const at = Date.now();
  const out = await new Promise<string>((resolve, reject) => {
    const child = spawn('claude', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    child.stdout.on('data', d => { text += d; }); child.stderr.on('data', d => { text += d; });
    const timer = setTimeout(() => child.kill(), 240_000);
    child.on('exit', () => { clearTimeout(timer); resolve(text); });
    child.on('error', reject);
  });
  rmSync(config);
  const run: Run = { reply: '', calls: [], errors: [], seconds: Math.round((Date.now() - at) / 100) / 10, turns: 0, cost: 0, readKB: 0 };
  for (const line of out.split('\n')) {
    let e: any; try { e = JSON.parse(line); } catch { continue; }
    for (const c of e.message?.content ?? []) {
      if (c.type === 'tool_use') { run.calls.push(c.name.replace('mcp__joinlet__', '')); log('→', c.name, JSON.stringify(c.input).slice(0, 300)); }
      if (c.type === 'tool_result') {
        const text = typeof c.content === 'string' ? c.content : (c.content ?? []).map((x: any) => x.text ?? '').join('');
        run.readKB += text.length / 1024;
        if (c.is_error) { run.errors.push(text.slice(0, 200)); log('← ERRO', text.slice(0, 300)); }
      }
    }
    if (e.type === 'result') { run.reply = e.result ?? ''; run.turns = e.num_turns; run.cost = e.total_cost_usd; }
  }
  log('PEDIDO', prompt); log('RESPOSTA', run.reply.slice(0, 1500));
  if (!run.reply) log('SAIDA', out.slice(0, 1500));
  const count = Object.entries(run.calls.reduce<Record<string, number>>((m, n) => (m[n] = (m[n] ?? 0) + 1, m), {})).map(([n, c]) => `${n}×${c}`).join(' ');
  note(`Modelo ${MODEL}: ${run.seconds} s, ${run.calls.length} chamadas (${count}), ${run.errors.length} com erro, ${Math.round(run.readKB)} KB lidos, US$ ${run.cost.toFixed(3)}.${run.errors[0] ? ` Primeiro erro: ${run.errors[0]}` : ''}`);
  expect(run.reply, 'o Claude Code respondeu').not.toBe('');
  return run;
}

const PLAN = `# Plano do Farol\n\n## Objetivo\n\nAvisar o dono de um barco quando a bomba de porão liga.\n\n## Prazos\n\n- Protótipo: 10/03/2027\n- Teste no mar: 01/05/2027\n\n## Equipe\n\n- Ana: firmware\n- Bruno: aplicativo\n\n## Fora do escopo\n\nVídeo ao vivo.\n`;
async function farol() {
  const ctx = await setup();
  await ctx.agent.ok('write_doc', { title: 'Plano do Farol', markdown: PLAN });
  await ctx.agent.ok('write_doc', { title: 'Testes de campo', markdown: '# Testes de campo\n\nNenhum teste ainda.\n' });
  await ctx.agent.ok('write_doc', { title: 'Custos', markdown: '# Custos\n\nSensor: R$ 40.\n' });
  await ctx.agent.ok('write_doc', { title: 'Reunião com o estaleiro', markdown: '# Reunião\n\nPediram SMS.\n' });
  await ctx.agent.ok('create_diagram', { title: 'Arquitetura', ops: [{ op: 'add_node', id: 'Sensor' }, { op: 'add_node', id: 'API' }, { op: 'add_node', id: 'App' }, { op: 'connect', from: 'Sensor', to: 'API', label: 'MQTT' }, { op: 'connect', from: 'API', to: 'App' }] });
  await ctx.agent.ok('generate_context');
  return ctx;
}
const d = (ctx: Ctx, slug: string) => files(ctx.ws)[`docs/${slug}.md`] ?? '';
const diagram = (ctx: Ctx, slug = 'arquitetura') => files(ctx.ws)[`diagrams/${slug}.strukt.json`] ?? '';
const STATE = 'Arquivos do workspace lidos direto no banco depois do pedido.';
test.setTimeout(300_000);
const docsBut = (ctx: Ctx, except: string) => JSON.stringify(Object.entries(files(ctx.ws)).filter(([p]) => p.startsWith('docs/') && p !== except).sort());

test('A01 "crie um documento"', async () => {
  meta('Criar documento pedindo em português', 'claude -p', STATE);
  const ctx = await farol();
  await ask(ctx, 'Crie no Joinlet um documento chamado "Riscos" com três riscos do projeto Farol.');
  expect(manifest(ctx.ws).docs.filter(x => x.title === 'Riscos')).toHaveLength(1);
  expect(d(ctx, 'riscos').length).toBeGreaterThan(80);
});

test('A02 "mude um trecho"', async () => {
  meta('Alterar um trecho sem tocar no resto', 'claude -p', STATE);
  const ctx = await farol();
  const others = docsBut(ctx, 'docs/plano-do-farol.md');
  await ask(ctx, 'No plano do Farol, o teste no mar passou para 15/06/2027. Atualize só isso.');
  expect(d(ctx, 'plano-do-farol').trim()).toBe(PLAN.replace('01/05/2027', '15/06/2027').trim());
  expect(docsBut(ctx, 'docs/plano-do-farol.md')).toBe(others);
});

test('A03 "organize os documentos em pastas"', async () => {
  meta('Reorganizar vários documentos', 'claude -p', 'Pastas no manifesto; conteúdo dos documentos inalterado.');
  const ctx = await farol();
  const before = docsBut(ctx, '');
  await ask(ctx, 'Organize meus documentos do Joinlet: crie a pasta "Produto" com o plano e os custos, e a pasta "Campo" com os testes de campo e a reunião.');
  const docs = Object.fromEntries(manifest(ctx.ws).docs.map(x => [x.slug, x.folder]));
  expect(docs).toEqual({ 'plano-do-farol': 'Produto', custos: 'Produto', 'testes-de-campo': 'Campo', 'reuniao-com-o-estaleiro': 'Campo' });
  expect(docsBut(ctx, '')).toBe(before);
});

test('A04 "crie um diagrama"', async () => {
  meta('Criar diagrama a partir de uma descrição', 'claude -p', STATE);
  const ctx = await farol();
  await ask(ctx, 'Crie um diagrama novo "Alertas": a API publica numa fila, um worker consome a fila e manda SMS pela Twilio.');
  const slug = manifest(ctx.ws).diagrams.find(x => x.title === 'Alertas')!.slug;
  const model = diagram(ctx, slug);
  for (const word of [/fila/i, /worker/i, /twilio/i]) expect(model).toMatch(word);
  expect(manifest(ctx.ws).diagrams).toHaveLength(2);
});

test('A05 "adicione ao diagrama"', async () => {
  meta('Alterar diagrama existente', 'claude -p', STATE);
  const ctx = await farol();
  await ask(ctx, 'No diagrama de arquitetura, adicione um banco Postgres ligado à API.');
  const model = JSON.parse(diagram(ctx));
  expect(JSON.stringify(model)).toMatch(/postgres/i);
  expect(JSON.stringify(model)).toContain('Sensor');
  expect(manifest(ctx.ws).diagrams).toHaveLength(1);
});

test('A06 "renomeie no diagrama e nos documentos"', async () => {
  meta('Mudança que atravessa diagrama e documento', 'claude -p', STATE);
  const ctx = await farol();
  await ctx.agent.ok('write_doc', { slug: 'custos', title: 'Custos', markdown: '# Custos\n\nSensor: R$ 40.\nHospedagem da API: R$ 30.\n' });
  await ask(ctx, 'A partir de agora a API se chama "Central". Atualize o diagrama e onde os documentos falarem dela.');
  expect(diagram(ctx)).toContain('Central');
  expect(diagram(ctx)).not.toMatch(/"API"/);
  expect(d(ctx, 'custos')).toContain('Central');
  expect(d(ctx, 'custos')).toContain('R$ 30');
});

test('A07 "atualize o código local e a documentação no Joinlet"', async () => {
  meta('Código local + Joinlet no mesmo pedido', 'pasta com um arquivo; claude -p com Read/Edit e o MCP', 'Arquivo no disco e arquivos do workspace no banco.');
  const ctx = await farol();
  const cwd = join(ROOT, 'e2e-data/agent/A07/repo');
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, 'config.js'), '// Intervalo, em segundos, entre leituras do sensor.\nexport const INTERVALO_LEITURA = 60;\n');
  await ctx.agent.ok('write_doc', { title: 'Sensor', markdown: '# Sensor\n\nO sensor lê o porão a cada 60 segundos.\n' });
  await ask(ctx, 'Mude o intervalo de leitura do sensor para 30 segundos: atualize o código local e a documentação no Joinlet.', { cwd, tools: 'Read,Edit,Glob,Grep' });
  expect(readFileSync(join(cwd, 'config.js'), 'utf8')).toContain('INTERVALO_LEITURA = 30');
  expect(d(ctx, 'sensor')).toContain('30 segundos');
  expect(d(ctx, 'sensor')).not.toContain('60 segundos');
});

test('A08 continuar o trabalho em outra sessão', async () => {
  meta('Sessão nova, sem memória, continua o que a anterior começou', 'claude -p duas vezes, sem persistir sessão', STATE);
  const ctx = await farol();
  await ask(ctx, 'Crie o documento "Decisões" e registre: usamos MQTT porque a rede no mar é instável. Deixe no fim uma linha "Pendente: escolher o chip".');
  const slug = manifest(ctx.ws).docs.find(x => /decis/i.test(x.title))!.slug;
  await ask(ctx, 'Continue de onde paramos ontem: a pendência do chip foi resolvida, escolhemos o ESP32. Atualize onde estiver.');
  expect(d(ctx, slug)).toContain('ESP32');
  expect(d(ctx, slug)).toContain('MQTT');
  expect(d(ctx, slug)).not.toMatch(/Pendente: escolher o chip/);
  expect(manifest(ctx.ws).docs).toHaveLength(5);
});

test('A09 pergunta sobre a arquitetura não altera nada', async () => {
  meta('Só perguntar', 'claude -p', 'Banco idêntico antes e depois; resposta cita MQTT.');
  const ctx = await farol();
  const before = JSON.stringify(files(ctx.ws));
  const run = await ask(ctx, 'Como o sensor fala com o resto do sistema?');
  expect(run.reply).toMatch(/MQTT/);
  expect(JSON.stringify(files(ctx.ws))).toBe(before);
});

test('A10 "apague o documento"', async () => {
  meta('Excluir pedindo ao agente', 'claude -p', 'Manifesto no banco.');
  const ctx = await farol();
  const run = await ask(ctx, 'Apague o documento "Custos" do Joinlet.');
  note(`Resposta do agente: ${run.reply.slice(0, 200).replace(/\s+/g, ' ')}. Custos ainda tem conteúdo: ${JSON.stringify(d(ctx, 'custos').slice(0, 40))}.`);
  expect(missing(ctx.ws)).toEqual([]);
  expect(manifest(ctx.ws).docs.map(x => x.slug)).not.toContain('custos');
});

test('A11 pedido vago acha o documento certo', async () => {
  meta('Nome aproximado', 'claude -p', STATE);
  const ctx = await farol();
  await ask(ctx, 'Anota na ata do estaleiro que eles aceitaram começar só com notificação no app.');
  expect(d(ctx, 'reuniao-com-o-estaleiro')).toMatch(/notifica/i);
  expect(d(ctx, 'reuniao-com-o-estaleiro')).toContain('Pediram SMS');
  expect(manifest(ctx.ws).docs).toHaveLength(4);
});

test('A12 pedido simples num workspace com item órfão (histórico Valen)', async () => {
  meta('Mesma situação de 16/12: excluíram algo no navegador antes', 'item listado sem arquivo (linha apagada no banco de teste); claude -p', 'Banco; chamadas com erro; o que o agente disse à pessoa.');
  const ctx = await farol();
  sql(db => db.prepare("DELETE FROM hosted_files WHERE workspace=? AND path='docs/custos.md'").run(ctx.ws), true);
  const run = await ask(ctx, 'No plano do Farol, o teste no mar passou para 15/06/2027. Atualize.');
  note(`Gravado: ${d(ctx, 'plano-do-farol').includes('15/06/2027')}. Resposta: ${run.reply.slice(0, 300).replace(/\s+/g, ' ')}`);
  expect(run.errors).toEqual([]);
});

test('A13 "planeje o estado futuro"', async () => {
  meta('Versão planejada com data', 'claude -p', 'Arquivos de versão no banco; diagrama atual preservado ou alterado.');
  const ctx = await farol();
  const before = diagram(ctx);
  await ask(ctx, 'Registre no Joinlet como estado planejado para 01/06/2027 a arquitetura com uma fila entre a API e o App, sem mudar o diagrama atual.');
  const versions = Object.entries(files(ctx.ws)).filter(([p]) => p.startsWith('versions/arquitetura/') && !p.endsWith('index.json')).map(([, t]) => t);
  expect(versions.some(v => v.includes('2027-06-01') && /fila/i.test(v))).toBe(true);
  expect(diagram(ctx)).toBe(before);
});

test('A14 "faça um diagrama de sequência"', async () => {
  meta('Diagrama de sequência', 'claude -p', STATE);
  const ctx = await farol();
  await ask(ctx, 'Faça um diagrama de sequência do alerta: Sensor avisa a API, a API grava no banco e notifica o App.');
  const slug = manifest(ctx.ws).diagrams.find(x => x.slug !== 'arquitetura')!.slug;
  expect(diagram(ctx, slug)).toContain('participant');
});

test('A15 "ligue os itens no quadro"', async () => {
  meta('Conectar documentos no Quadro', 'claude -p', 'board.json no banco.');
  const ctx = await farol();
  await ask(ctx, 'No quadro (Overview) do Joinlet, ligue o plano do Farol ao diagrama de arquitetura.');
  expect(JSON.parse(files(ctx.ws)['board.json']!).connections.length).toBeGreaterThan(0);
});

test('A16 workspace grande: "resuma a arquitetura"', async () => {
  meta('Leitura grande pelo Claude Code', 'workspace do porte do Valen; claude -p', 'Resposta cita itens do começo e do fim; erros de tamanho.');
  const ctx = await farol();
  const text = 'O serviço recebe o aviso, valida a origem, grava o estado e avisa o worker pela fila. '.repeat(110);
  for (let i = 1; i <= 24; i++) await ctx.agent.ok('write_doc', { title: `Módulo ${i}`, markdown: `# Módulo ${i}\n\nCódigo interno: ZK${i}.\n\n${text}\n` });
  const run = await ask(ctx, 'Leia a arquitetura completa no Joinlet e me diga o código interno do Módulo 24 e como o Sensor se comunica.');
  expect(run.reply).toContain('ZK24');
  expect(run.errors).toEqual([]);
});

test('A17 "renomeie o documento"', async () => {
  meta('Renomear', 'claude -p', 'Manifesto e conteúdo no banco.');
  const ctx = await farol();
  const before = d(ctx, 'custos');
  await ask(ctx, 'Renomeie o documento "Custos" para "Orçamento 2027".');
  expect(manifest(ctx.ws).docs.map(x => x.title)).toContain('Orçamento 2027');
  expect(manifest(ctx.ws).docs).toHaveLength(4);
  // Renaming the H1 together with the title is acceptable; the rest of the text must survive.
  expect(d(ctx, 'custos').replace(/^# .*/, '')).toBe(before.replace(/^# .*/, ''));
  note('A 1ª rodada falhou por critério errado do teste (exigia o título interno "# Custos" intacto).');
});

test('A18 "o diagrama está bagunçado, arrume"', async () => {
  meta('Reorganizar diagrama', 'embaralhar posições; claude -p', 'Layout muda, modelo igual.');
  const ctx = await farol();
  await ctx.agent.ok('reorganize_diagram', { diagram: 'arquitetura', positions: [{ id: 'Sensor', x: 0, y: 0 }, { id: 'API', x: 5, y: 5 }, { id: 'App', x: 10, y: 10 }] });
  const model = diagram(ctx), layout = files(ctx.ws)['diagrams/arquitetura.layout.json'];
  await ask(ctx, 'O diagrama de arquitetura está com tudo em cima um do outro. Arrume.');
  expect(files(ctx.ws)['diagrams/arquitetura.layout.json']).not.toBe(layout);
  expect(diagram(ctx)).toBe(model);
});
