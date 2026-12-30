import { test, expect, meta, note, setup, files, manifest, missing, sql, api, log, openApp, shot } from './helpers';

const DB_CHECK = 'Leitura direta do banco SQLite do serviço (arquivos do workspace), sem passar pelo MCP.';

async function withDiagram() {
  const ctx = await setup();
  await ctx.agent.ok('create_diagram', { title: 'Arquitetura', ops: [{ op: 'add_node', id: 'Web' }, { op: 'add_node', id: 'API' }, { op: 'add_node', id: 'Banco' }, { op: 'connect', from: 'Web', to: 'API', label: 'HTTPS' }, { op: 'connect', from: 'API', to: 'Banco' }] });
  return ctx;
}
const model = (ws: string, slug: string) => JSON.parse(files(ws)[`diagrams/${slug}.strukt.json`]!);

test('T01 documento: criar, ler, listar e atualizar', async ({ page }) => {
  meta('Ferramentas write_doc, get_doc e list_diagrams em uso normal', 'write_doc novo; list_diagrams; get_doc; write_doc com slug; abrir no navegador', `${DB_CHECK} E o documento aberto no navegador.`);
  const { account, ws, agent } = await setup();
  await agent.ok('write_doc', { title: 'Plano do produto', markdown: '# Plano\n\nPrimeira versão.\n' });
  expect((await agent.ok('list_diagrams')).text).toContain('plano-do-produto');
  expect((await agent.ok('get_doc', { slug: 'plano-do-produto' })).text).toContain('Primeira versão');
  await agent.ok('write_doc', { slug: 'plano-do-produto', title: 'Plano do produto', markdown: '# Plano\n\nSegunda versão.\n' });
  expect(files(ws)['docs/plano-do-produto.md']).toBe('# Plano\n\nSegunda versão.\n');
  expect(manifest(ws).docs.map(d => d.slug)).toEqual(['plano-do-produto']);
  await openApp(page, account);
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Plano do produto', exact: true }).click();
  await expect(page.locator('body')).toContainText('Segunda versão');
  await shot(page);
});

test('T02 diagrama: criar, ler, resumir contexto e visualizar', async () => {
  meta('Ferramentas create_diagram, get_diagram, get_context, view_diagram, get_architecture', 'criar por ops e ler por quatro caminhos', DB_CHECK);
  const { ws, agent } = await withDiagram();
  expect(model(ws, 'arquitetura')).toBeTruthy();
  for (const [name, args] of [['get_diagram', { diagram: 'arquitetura' }], ['get_context', { diagram: 'arquitetura' }], ['view_diagram', { diagram: 'arquitetura' }], ['get_architecture', {}]] as const) {
    expect((await agent.ok(name, args)).text).toMatch(/API|arquitetura/i);
  }
});

test('T03 busca e navegação no modelo', async () => {
  meta('Ferramentas search_elements, search_model, get_element, get_neighbors, find_path', 'buscar "api", ler o elemento, vizinhos e caminho Web→Banco; erros para id inexistente', 'Resultados conferidos contra o JSON do diagrama no banco.');
  const { agent } = await withDiagram();
  expect((await agent.ok('search_elements', { query: 'api' })).text).toContain('API');
  expect((await agent.ok('search_model', { query: 'banco' })).text).toContain('Banco');
  await agent.ok('get_element', { diagram: 'arquitetura', id: 'API' });
  expect((await agent.ok('get_neighbors', { diagram: 'arquitetura', id: 'API' })).text).toContain('Banco');
  expect((await agent.ok('find_path', { diagram: 'arquitetura', from: 'Web', to: 'Banco' })).text).toContain('API');
  const bad = await agent.call('get_element', { diagram: 'arquitetura', id: 'api ' });
  expect(bad.error).toBe(true);
  note(`Erro de get_element com id errado: "${bad.text}" (não sugere o id certo nem a ferramenta para listar).`);
  expect((await agent.call('find_path', { diagram: 'arquitetura', from: 'Banco', to: 'Web' })).error).toBe(true);
});

test('T04 editar diagrama com apply_ops', async () => {
  meta('apply_ops: adicionar, conectar, renomear, remover; lote com erro não grava nada', 'lote válido; lote com id inexistente', DB_CHECK);
  const { ws, agent } = await withDiagram();
  await agent.ok('apply_ops', { diagram: 'arquitetura', summary: 'cache', ops: [{ op: 'add_node', id: 'Cache' }, { op: 'connect', from: 'API', to: 'Cache' }, { op: 'rename', id: 'Banco', to: 'Postgres' }] });
  const after = files(ws)['diagrams/arquitetura.strukt.json']!;
  expect(after).toContain('Cache'); expect(after).toContain('Postgres'); expect(after).not.toContain('"Banco"');
  const bad = await agent.call('apply_ops', { diagram: 'arquitetura', summary: 'x', ops: [{ op: 'add_node', id: 'Fila' }, { op: 'remove', id: 'NaoExiste' }] });
  expect(bad.error).toBe(true);
  expect(files(ws)['diagrams/arquitetura.strukt.json']).toBe(after);
});

test('T05 erros comuns dizem ao agente o que fazer', async () => {
  meta('Mensagens de erro para slug inexistente, JSON inválido, duas fontes, documento inexistente', 'chamar com argumentos errados', 'Texto de cada erro registrado no log; banco inalterado.');
  const { ws, agent } = await withDiagram();
  const before = JSON.stringify(files(ws));
  const cases: [string, Record<string, unknown>, RegExp][] = [
    ['get_diagram', { diagram: 'nao-existe' }, /Disponíveis: arquitetura/],
    ['get_doc', { slug: 'nao-existe' }, /Disponíveis/],
    ['write_doc', { slug: 'nao-existe', title: 'X', markdown: 'x' }, /Omita "slug"/],
    ['create_diagram', { title: 'X' }, /exatamente um/],
    ['create_diagram', { title: 'X', json: '{quebrado' }, /linha/],
    ['create_diagram', { title: 'X', template: 'zzz' }, /list_templates/],
    ['apply_ops', { diagram: 'arquitetura', summary: 's', ops: [{ op: 'voar' }] }, /op|operaç/i],
    ['save_version', { diagram: 'arquitetura', message: 'm', stage: 'futuro' }, /planejado/i],
  ];
  for (const [name, args, expected] of cases) {
    const r = await agent.call(name, args);
    expect.soft(r.error, name).toBe(true);
    expect.soft(r.text, name).toMatch(expected);
  }
  expect(JSON.stringify(files(ws))).toBe(before);
});

test('T06 reorganizar e compor cena preservam o conteúdo', async () => {
  meta('reorganize_diagram e compose_diagram', 'posicionar um nó, compor; grupo como alvo deve ser recusado', DB_CHECK);
  const { ws, agent } = await withDiagram();
  const before = files(ws)['diagrams/arquitetura.strukt.json'];
  await agent.ok('reorganize_diagram', { diagram: 'arquitetura', positions: [{ id: 'Web', x: 1000, y: 500 }] });
  const layout = JSON.parse(files(ws)['diagrams/arquitetura.layout.json']!);
  expect(layout.nodes.Web).toMatchObject({ x: 1000, y: 500 });
  expect(files(ws)['diagrams/arquitetura.strukt.json']).toBe(before);
  await agent.ok('compose_diagram', { diagram: 'arquitetura' });
  expect((await agent.call('reorganize_diagram', { diagram: 'arquitetura', positions: [{ id: 'Nada', x: 0, y: 0 }] })).error).toBe(true);
});

test('T07 catálogo, modelos prontos e biblioteca própria', async () => {
  meta('list_components, list_templates, save_component, save_template, create_diagram por template', 'listar, salvar componente e template, criar a partir do template salvo', DB_CHECK);
  const { ws, agent } = await withDiagram();
  const comps = await agent.ok('list_components', { query: 'postgres', limit: 5 });
  await agent.ok('list_templates', { query: 'aws' });
  await agent.ok('save_component', { diagram: 'arquitetura', element: 'Banco', title: 'Meu banco' });
  const saved = await agent.ok('save_template', { diagram: 'arquitetura', title: 'Meu modelo' });
  expect(files(ws)['library.json']).toContain('Meu banco');
  await agent.ok('create_diagram', { title: 'Do modelo', template: /Template (\S+) salvo/.exec(saved.text)![1] });
  expect(files(ws)['diagrams/do-modelo.strukt.json']).toContain('Banco');
  note(`list_components devolve ${Math.round(comps.text.length / 1024)} KB mesmo com limit 5.`);
});

test('T08 versões e linha do tempo', async () => {
  meta('save_version e get_timeline, com estado planejado', 'versão atual e versão planejada com data', DB_CHECK);
  const { ws, agent } = await withDiagram();
  await agent.ok('save_version', { diagram: 'arquitetura', message: 'base' });
  await agent.ok('save_version', { diagram: 'arquitetura', message: 'meta', stage: 'planejado', target: '2027-03-01' });
  const versions = Object.entries(files(ws)).filter(([p]) => p.startsWith('versions/arquitetura/') && !p.endsWith('index.json'));
  expect(versions).toHaveLength(2);
  expect(versions.map(([, t]) => JSON.parse(t).author)).toEqual(['agent', 'agent']);
  expect((await agent.ok('get_timeline', { diagram: 'arquitetura' })).text).toContain('2027-03-01');
});

test('T09 pastas e quadro (organize_workspace, get_overview, connect_overview, space_overview)', async ({ page }) => {
  meta('Reorganizar documentos em pastas e ligar itens no Quadro', 'criar 2 docs; criar pasta e mover; ligar cards; abrir no navegador', `${DB_CHECK} E a barra lateral no navegador.`);
  const { account, ws, agent } = await withDiagram();
  await agent.ok('write_doc', { title: 'Visão', markdown: '# Visão' });
  await agent.ok('write_doc', { title: 'Riscos', markdown: '# Riscos' });
  const wrong = await agent.call('organize_workspace', { ops: [{ op: 'move', kind: 'doc', slug: 'visao', folder: 'Produto' }] });
  note(`Schema de organize_workspace é z.array(unknown): o agente não vê os campos. Chute razoável devolveu: ${wrong.text.slice(0, 250)}`);
  const tool = (await agent.client.listTools()).tools.find(t => t.name === 'organize_workspace')!;
  log('schema', tool.inputSchema);
  const overview = await agent.ok('get_overview');
  const cards = (JSON.parse(overview.text).board.cards ?? []) as { id: string }[];
  log('cards', cards.map(c => c.id));
  if (cards.length >= 2) await agent.ok('connect_overview', { connections: [{ from: cards[0]!.id, to: cards[1]!.id, label: 'base' }] });
  await agent.call('space_overview');
  await openApp(page, account);
  await shot(page);
  expect(missing(ws)).toEqual([]);
  expect.soft(JSON.stringify((tool.inputSchema as any).properties.ops), 'o schema descreve os campos de cada operação').toMatch(/folder/);
});

test('T10 evidências de código no workspace da nuvem', async () => {
  meta('add_evidence: válida, caminho proibido e id com erro de digitação', 'registrar referência; tentar ../ e id errado', DB_CHECK);
  const { ws, agent } = await withDiagram();
  const good = await agent.call('add_evidence', { diagram: 'arquitetura', id: 'API', refs: [{ path: 'src/api.ts', line: 3, contains: 'app' }] });
  expect(good.error, good.text).toBe(false);
  expect(files(ws)['evidence.json']).toContain('src/api.ts');
  expect((await agent.call('add_evidence', { diagram: 'arquitetura', id: 'API', refs: [{ path: '../etc/passwd' }] })).error).toBe(true);
  const typo = await agent.call('add_evidence', { diagram: 'arquitetura', id: 'Apii', refs: [{ path: 'src/a.ts' }] });
  expect(typo.text).toContain('Você quis dizer "API"');
  if (/joinlet check/.test(good.text)) note('Na nuvem a resposta manda rodar "joinlet check --dir ." num repositório que o agente pode não ter.');
});

test('T11 generate_context', async () => {
  meta('Gerar o contexto para agentes', 'generate_context duas vezes', DB_CHECK);
  const { ws, agent } = await withDiagram();
  await agent.ok('generate_context');
  expect(files(ws)['context/ARCHITECTURE.md']).toContain('Banco');
  await agent.ok('generate_context');
});

test('T12 comentários, fluxos, perspectivas, entidades e relações (só leitura)', async () => {
  meta('get_comments, get_flows, get_perspectives, get_entity_views, get_relation', 'ler vazio e com id inexistente', 'Respostas registradas; banco inalterado.');
  const { ws, agent } = await withDiagram();
  const before = JSON.stringify(files(ws));
  await agent.ok('get_comments');
  await agent.ok('get_flows', { diagram: 'arquitetura' });
  expect((await agent.ok('get_perspectives', { diagram: 'arquitetura' })).text).toMatch(/C4/);
  expect((await agent.call('get_entity_views', { entity: 'x' })).error).toBe(true);
  expect((await agent.call('get_relation', { relation: 'x' })).error).toBe(true);
  expect(JSON.stringify(files(ws))).toBe(before);
});

test('T13 ferramentas oferecidas funcionam no workspace da nuvem', async () => {
  meta('Histórico Valen: get_sync_status e get_implementation_plan sempre falham na nuvem', 'listar ferramentas e chamar as de código sem repositório ligado', 'Respostas do serviço real registradas no log.');
  const { agent } = await setup();
  const names = (await agent.client.listTools()).tools.map(t => t.name);
  log('tools', names.length, names);
  const broken: string[] = [];
  for (const [name, args] of [['get_sync_status', {}], ['get_implementation_plan', {}], ['request_repository_sync', {}], ['get_repository_analysis_plan', {}], ['list_repository_files', {}], ['read_repository_file', { path: 'README.md' }]] as const) {
    if (!names.includes(name)) continue;
    const r = await agent.call(name, args);
    if (r.error) broken.push(`${name}: ${r.text.slice(0, 160)}`);
  }
  note(broken.join(' || '));
  expect(broken, 'ferramentas anunciadas que só devolvem erro neste workspace').toEqual([]);
});

test('T14 tamanho das leituras grandes cabe no limite do Claude Code', async () => {
  meta('Histórico Valen: get_architecture de 59–63 KB por leitura', 'workspace do porte do Valen (8 diagramas, 14 docs de ~9 KB) e get_architecture', 'Bytes da resposta MCP; limite padrão do Claude Code é 25.000 tokens (~75–100 KB).');
  const { agent } = await setup();
  const text = 'O serviço recebe a chamada, valida a autorização, grava o estado e avisa o worker pela fila. '.repeat(100);
  for (let i = 1; i <= 14; i++) await agent.ok('write_doc', { title: `Documento ${i}`, markdown: `# Documento ${i}\n\n${text}\n` });
  for (let i = 1; i <= 8; i++) await agent.ok('create_diagram', { title: `Diagrama ${i}`, ops: Array.from({ length: 12 }, (_, n) => ({ op: 'add_node', id: `Componente ${i}-${n}` })) });
  const arch = await agent.ok('get_architecture');
  note(`get_architecture devolveu ${Math.round(arch.text.length / 1024)} KB (~${Math.round(arch.text.length / 3.3 / 1000)} mil tokens) numa chamada, sem filtro nem paginação; ${arch.ms} ms.`);
  expect(arch.text.length).toBeLessThan(40_000);
});

test('T15 mudar um trecho sem reenviar o documento inteiro', async () => {
  meta('Histórico Valen: cada ajuste reenviava 11–18 KB (15 write_doc para mudanças pontuais)', 'procurar ferramenta de edição parcial', 'Lista de ferramentas do servidor e schema de write_doc.');
  const { agent } = await setup();
  const tools = (await agent.client.listTools()).tools;
  const partial = tools.filter(t => /edit|patch|replace|append|section/i.test(`${t.name} ${Object.keys((t.inputSchema as any).properties ?? {})}`) && /doc/i.test(t.name));
  expect(partial.map(t => t.name), 'ferramenta para alterar um trecho de documento').not.toEqual([]);
});

test('T16 documento grande (180 mil caracteres) e acima do limite', async ({ page }) => {
  meta('Documento grande gravado, relido e aberto no navegador; acima do limite é recusado', 'write_doc 180k; get_doc; abrir; write_doc 200.001', `${DB_CHECK} Tempo de abertura no navegador.`);
  const { account, ws, agent } = await setup();
  const big = '# Grande\n\n' + Array.from({ length: 1800 }, (_, i) => `## Seção ${i}\n\n${'conteúdo '.repeat(9)}\n`).join('\n').slice(0, 180_000);
  const w = await agent.ok('write_doc', { title: 'Grande', markdown: big });
  const r = await agent.ok('get_doc', { slug: 'grande' });
  expect(r.text).toBe(big);
  expect(files(ws)['docs/grande.md']).toBe(big);
  const over = await agent.call('write_doc', { title: 'Enorme', markdown: 'x'.repeat(200_001) });
  expect(over.error).toBe(true);
  await openApp(page, account);
  const at = Date.now();
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Grande', exact: true }).click();
  await expect(page.locator('.cm-content')).toContainText('Seção 1');
  note(`write_doc ${w.ms} ms; get_doc ${r.ms} ms (~${Math.round(big.length / 3300)} mil tokens, acima do limite de 25 mil do Claude Code); abrir no navegador ${Date.now() - at} ms. Erro acima do limite: ${over.text.slice(0, 160)}`);
});
