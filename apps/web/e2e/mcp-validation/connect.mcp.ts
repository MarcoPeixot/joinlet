import { randomBytes } from 'node:crypto';
import { test, expect, meta, note, log, setup, createAccount, createWorkspace, authorize, connect, refresh, api, http, sql, files, hashToken, openApp, signedIn, shot, ORIGIN, ROOT, login, type Account } from './helpers';
import { claudeHome } from './claudeCode';
import type { BrowserContext, Page } from '@playwright/test';

/** Visits the authorization address in the person's browser and picks a workspace. */
async function consent(context: BrowserContext, url: string, pick?: string) {
  const page = await context.newPage();
  await page.goto(url);
  await expect(page.getByRole('heading', { name: 'Autorizar agente no Joinlet' })).toBeVisible();
  if (pick) await page.getByLabel('Workspace').selectOption({ label: pick });
  await page.getByRole('button', { name: 'Autorizar' }).click();
  await page.waitForURL(/localhost:\d+\/callback|\/mcp\/consent/).catch(() => {});
  await page.waitForTimeout(800);
  await page.close();
}
const expire = (access: string) => sql(db => db.prepare("UPDATE records SET expires=1 WHERE kind='access' AND id=?").run(hashToken(access)), true);

test('C01 do cadastro ao Claude Code conectado, seguindo a tela', async ({ page, context }) => {
  meta('Primeira conexão de ponta a ponta', 'abrir app; criar conta; Chat; "Usar com seu agente"; rodar os dois comandos mostrados com o Claude Code real; autorizar no navegador', '`claude mcp list` mostra Connected e o token do Claude Code lista o workspace pelo MCP.');
  const email = `c01-${randomBytes(4).toString('hex')}@example.test`, password = 'T!' + randomBytes(12).toString('base64url');
  const started = Date.now(); const steps: string[] = [];
  const step = (s: string) => steps.push(`${s} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  await context.addInitScript(() => localStorage.setItem('joinlet:locale', 'pt-BR'));
  await page.goto(ORIGIN + '/app/?lang=pt-BR'); step('1 abrir o app');
  await page.getByRole('button', { name: 'Entrar na conta' }).click(); step('2 "Entrar na conta"');
  await page.getByRole('button', { name: 'Criar uma conta' }).click(); step('3 "Criar uma conta"');
  await page.getByLabel('E-mail', { exact: true }).fill(email);
  await page.getByLabel('Senha', { exact: true }).fill(password);
  await page.getByLabel('Confirmar senha', { exact: true }).fill(password); step('4 preencher e-mail e senha duas vezes');
  await page.getByRole('button', { name: 'Criar conta', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Compartilhar workspace' })).toBeVisible(); step('5 "Criar conta"');
  await page.getByRole('button', { name: 'Chat com a IA' }).click(); step('6 abrir "Chat com a IA"');
  await shot(page, '-chat');
  await page.getByRole('button', { name: 'Usar com seu agente' }).first().click(); step('7 "Usar com seu agente"');
  const dialog = page.getByRole('dialog', { name: 'Usar com seu agente' });
  const command = `claude mcp add --scope user --transport http joinlet ${ORIGIN}/mcp && claude mcp login joinlet`;
  await expect(dialog).toContainText(command);
  await shot(page, '-comando');
  const cc = claudeHome('c01');
  cc.run('mcp', 'add', '--scope', 'user', '--transport', 'http', 'joinlet', `${ORIGIN}/mcp`); step('8 rodar "claude mcp add"');
  const out = await cc.login(url => consent(context, url)); step('9 "claude mcp login", escolher workspace e "Autorizar"');
  const list = cc.run('mcp', 'list'); step('10 conferir "claude mcp list"');
  expect(out).toMatch(/Authenticated|success|connected/i);
  expect(list).toMatch(/joinlet.*Connected/s);
  const agent = await connect({ access_token: cc.tokens()!.accessToken, refresh_token: '', client_id: '' });
  expect((await agent.ok('list_diagrams')).text).toContain('Joinlet Cloud');
  note(`${steps.length} passos (o 10º é só conferência; falta ainda abrir uma nova sessão do agente, como a tela manda): ${steps.join('; ')}. O navegador que o Claude Code abre foi substituído por um que só captura o endereço.`);
});

test('C02 autorizar o agente sem estar logado no navegador', async ({ browser }) => {
  meta('Agente abre um navegador em que a pessoa não está logada (outro navegador padrão, sessão de 30 dias vencida)', 'claude mcp login; abrir o endereço num navegador limpo; esperar uma tela para entrar e continuar', 'Tela do navegador e `claude mcp list`.');
  const context = await browser.newContext();
  const cc = claudeHome('c02');
  cc.run('mcp', 'add', '--scope', 'user', '--transport', 'http', 'joinlet', `${ORIGIN}/mcp`);
  let text = '';
  await cc.login(async url => {
    const page = await context.newPage();
    await page.goto(url);
    await page.waitForTimeout(800);
    await shot(page, '-sem-sessao');
    text = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
  });
  note(`Sem sessão, a pessoa vê: "${text}". Não há link para entrar; a tela "Entrar no Joinlet" do consentimento nunca é alcançada quando o GitHub está desligado (como em produção).`);
  await context.close();
  expect(text).toMatch(/Entrar no Joinlet/);
});

test('C03 recusar o consentimento', async ({ page }) => {
  meta('A pessoa não quer autorizar o agente', 'abrir a tela de autorização e procurar como recusar', 'Botões e links da tela; o agente deve receber access_denied.');
  const account = await createAccount();
  await signedIn(page.context(), account);
  const reg = await (await http('/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://localhost:41399/callback'], client_name: 'Agente', token_endpoint_auth_method: 'none', grant_types: ['authorization_code'], response_types: ['code'] }) })).json() as { client_id: string };
  await page.goto(`${ORIGIN}/authorize?${new URLSearchParams({ client_id: reg.client_id, redirect_uri: 'http://localhost:41399/callback', response_type: 'code', code_challenge_method: 'S256', code_challenge: 'x'.repeat(43), scope: 'strukt', resource: `${ORIGIN}/mcp` })}`);
  await shot(page);
  const options = await page.locator('button, a').allInnerTexts();
  note(`Opções na tela de consentimento: ${options.join(', ')}.`);
  await expect(page.getByRole('button', { name: /Recusar|Cancelar|Negar/ })).toBeVisible({ timeout: 2000 });
});

test('C04 dois workspaces: o agente fica preso ao escolhido e a troca é refazer o login', async ({ context }) => {
  meta('Conta com dois workspaces; escolher, depois trocar', 'criar 2º workspace; conectar no 2º; escrever; logout + login no 1º', 'Banco: o documento só existe no workspace escolhido.');
  const account = await createAccount();
  const second = await createWorkspace(account, 'Projeto B');
  await signedIn(context, account);
  const cc = claudeHome('c04');
  cc.run('mcp', 'add', '--scope', 'user', '--transport', 'http', 'joinlet', `${ORIGIN}/mcp`);
  await cc.login(url => consent(context, url, 'Projeto B'));
  let agent = await connect({ access_token: cc.tokens()!.accessToken, refresh_token: '', client_id: '' });
  expect((await agent.ok('list_diagrams')).text).toContain('"Projeto B"');
  await agent.ok('write_doc', { title: 'Só em B', markdown: 'b' });
  expect(Object.keys(files(second))).toContain('docs/so-em-b.md');
  expect(Object.keys(files(account.ws))).not.toContain('docs/so-em-b.md');
  cc.run('mcp', 'logout', 'joinlet');
  await cc.login(url => consent(context, url, 'My workspace'));
  agent = await connect({ access_token: cc.tokens()!.accessToken, refresh_token: '', client_id: '' });
  expect((await agent.ok('list_diagrams')).text).toContain('"My workspace"');
  note('Trocar de workspace exige "claude mcp logout/login"; o texto de list_diagrams diz isso, mas nenhuma ferramenta lista ou troca de workspace.');
});

test('C05 a tela de consentimento vem com o workspace aberto por último pré-selecionado', async ({ page }) => {
  meta('Risco de autorizar o workspace errado', 'criar Projeto B; abrir "My workspace" no app; abrir consentimento', 'Valor selecionado no formulário.');
  const account = await createAccount();
  await createWorkspace(account, 'Projeto B');
  await openApp(page, account, `?`);
  await page.goto(`${ORIGIN}/app/?lang=pt-BR&workspace=${encodeURIComponent(account.ws)}`);
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toContainText('My workspace');
  await page.waitForTimeout(1500);
  const reg = await (await http('/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://localhost:41399/callback'], client_name: 'Agente', token_endpoint_auth_method: 'none', grant_types: ['authorization_code'], response_types: ['code'] }) })).json() as { client_id: string };
  await page.goto(`${ORIGIN}/authorize?${new URLSearchParams({ client_id: reg.client_id, redirect_uri: 'http://localhost:41399/callback', response_type: 'code', code_challenge_method: 'S256', code_challenge: 'x'.repeat(43), scope: 'strukt', resource: `${ORIGIN}/mcp` })}`);
  const selected = await page.getByLabel('Workspace').evaluate((s: HTMLSelectElement) => s.selectedOptions[0]!.text);
  note(`Pré-selecionado: ${selected}.`);
  expect(selected).toBe('My workspace');
});

test('C06 token de acesso vencido: o Claude Code renova sozinho', async ({ context }) => {
  meta('Passada 1 hora, o token de acesso vence', 'conectar; vencer o token no banco (simula o tempo) e no arquivo do cliente; claude mcp list', 'Connected e token novo gravado.');
  const account = await createAccount();
  await signedIn(context, account);
  const cc = claudeHome('c06');
  cc.run('mcp', 'add', '--scope', 'user', '--transport', 'http', 'joinlet', `${ORIGIN}/mcp`);
  await cc.login(url => consent(context, url));
  const before = cc.tokens()!.accessToken;
  expire(before);
  cc.saveTokens(t => { t.expiresAt = 1; });
  expect((await http('/mcp', { method: 'POST', headers: { authorization: `Bearer ${before}` } })).status).toBe(401);
  expect(cc.run('mcp', 'list')).toMatch(/joinlet.*Connected/s);
  expect(cc.tokens()!.accessToken).not.toBe(before);
});

test('C07 refresh token vencido (30 dias): o agente pede para autorizar de novo', async ({ context }) => {
  meta('Volta depois de um mês', 'vencer access e refresh no banco; claude mcp list', 'Estado "Needs authentication", sem travar.');
  const account = await createAccount();
  await signedIn(context, account);
  const cc = claudeHome('c07');
  cc.run('mcp', 'add', '--scope', 'user', '--transport', 'http', 'joinlet', `${ORIGIN}/mcp`);
  await cc.login(url => consent(context, url));
  const t = cc.tokens()!;
  expire(t.accessToken);
  sql(db => db.prepare("UPDATE records SET expires=1 WHERE kind='refresh' AND id=?").run(hashToken(t.refreshToken)), true);
  cc.saveTokens(x => { x.expiresAt = 1; });
  const list = cc.run('mcp', 'list');
  expect(list).toMatch(/Needs authentication|Failed/);
  note(list.split('\n').find(l => l.includes('joinlet')) ?? '');
});

test('C08 duas sessões do agente renovando o mesmo token ao mesmo tempo', async () => {
  meta('Duas janelas do agente, token vencido', 'duas renovações simultâneas com o mesmo refresh token, depois renovar com o token recebido', 'Status HTTP do /token.');
  const account = await createAccount();
  const t = await authorize(account);
  const [a, b] = await Promise.all([refresh(t), refresh(t)]);
  const bodies = [await a.json(), await b.json()] as { error_description?: string; refresh_token?: string }[];
  note(`Renovações: ${a.status} e ${b.status} (${bodies.find(x => x.error_description)?.error_description ?? ''}). Refresh token é de uso único, sem tolerância: a sessão que perder a corrida precisa relogar se não reler o arquivo.`);
  expect([a.status, b.status]).toEqual([200, 200]);
});

test('C09 trocar a senha revoga o agente', async () => {
  meta('Acesso revogado', 'conectar; trocar senha pelo serviço; chamar ferramenta e renovar', '401 no MCP e no refresh.');
  const { account, agent } = await setup();
  await agent.ok('list_diagrams');
  const r = await api(account, '/api/auth/change-password', { currentPassword: account.password, password: 'N!' + randomBytes(10).toString('base64url') });
  expect(r.status).toBe(200);
  const after = await agent.call('list_diagrams');
  expect(after.error).toBe(true);
  const renewed = await refresh(agent.tokens);
  note(`MCP após trocar senha: "${after.text.slice(0, 150)}". Refresh: ${renewed.status}.`);
  const mcp = renewed.ok ? (await http('/mcp', { method: 'POST', headers: { authorization: `Bearer ${((await renewed.json()) as { access_token: string }).access_token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' })).status : 401;
  expect(mcp).toBe(401);
});

test('C10 a pessoa consegue ver e desconectar os agentes conectados', async ({ page }) => {
  meta('Gerenciar acessos dados a agentes', 'conectar um agente; abrir Configurações e percorrer as abas procurando o agente', 'Texto de todas as abas de Configurações.');
  const { account, agent } = await setup();
  await agent.ok('list_diagrams');
  await openApp(page, account);
  await page.getByRole('button', { name: 'Configurações (⌘,)' }).click();
  const dialog = page.getByRole('dialog').first();
  let text = await dialog.innerText();
  const tabs = await dialog.getByRole('button').allInnerTexts();
  for (const tab of tabs.filter(t => t.trim() && !/Fechar|Sair|Excluir|Salvar/.test(t)).slice(0, 8)) {
    await dialog.getByRole('button', { name: tab.trim(), exact: true }).first().click({ timeout: 2000 }).catch(() => {});
    text += '\n' + await dialog.innerText().catch(() => '');
  }
  await shot(page);
  log(text);
  expect(text).toMatch(/Agentes conectados|Desconectar agente|Revogar/i);
});

test('C11 sair da conta no navegador não derruba o agente; excluir a conta derruba', async () => {
  meta('Sessão do navegador x acesso do agente', 'logout do navegador; chamar MCP; excluir conta; chamar MCP', 'Status do MCP.');
  const { account, agent } = await setup();
  expect((await api(account, '/api/auth/logout', {})).status).toBe(200);
  await agent.ok('list_diagrams');
  const again = await login(account.email, account.password);
  expect((await api(again, '/api/auth/delete-account', { password: account.password })).status).toBe(200);
  expect((await agent.call('list_diagrams')).error).toBe(true);
  expect((await refresh(agent.tokens)).status).toBe(400);
});

test('C12 escolher acesso só de leitura para o agente', async ({ page }) => {
  meta('A pessoa quer que o agente só leia', 'procurar a opção na tela de consentimento', 'Campos do formulário de autorização.');
  const account = await createAccount();
  await signedIn(page.context(), account);
  const reg = await (await http('/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://localhost:41399/callback'], client_name: 'Agente', token_endpoint_auth_method: 'none', grant_types: ['authorization_code'], response_types: ['code'] }) })).json() as { client_id: string };
  await page.goto(`${ORIGIN}/authorize?${new URLSearchParams({ client_id: reg.client_id, redirect_uri: 'http://localhost:41399/callback', response_type: 'code', code_challenge_method: 'S256', code_challenge: 'x'.repeat(43), scope: 'strukt', resource: `${ORIGIN}/mcp` })}`);
  await shot(page);
  await expect(page.getByText(/somente leitura|só leitura/i)).toBeVisible({ timeout: 2000 });
});

test('C13 convidado somente leitura não consegue autorizar agente no workspace dos outros', async ({ browser }) => {
  meta('Permissão negada por convite', 'dono cria convite view; convidado entra e abre a autorização; outra conta tenta autorizar o workspace alheio', 'Tela do convidado, resposta 400 e banco inalterado.');
  const owner = await createAccount(), stranger = await createAccount();
  expect((await api(owner, '/api/share/invites', { name: 'leitor', role: 'view', ttl: '1h' })).status).toBe(200);
  const url = (await api(owner, '/api/share')).data.invites[0].url as string;
  const context = await browser.newContext();
  const guest = await context.newPage();
  await guest.goto(url);
  await guest.waitForTimeout(2000);
  await shot(guest, '-convidado');
  const chat = guest.getByRole('button', { name: 'Chat com a IA' });
  if (await chat.count()) await chat.click({ timeout: 3000 }).catch(() => {});
  expect(await guest.getByRole('button', { name: 'Usar com seu agente' }).count()).toBe(0);
  await expect(authorize(stranger, owner.ws)).rejects.toThrow(/consent 400/);
  await context.close();
});

test('C14 F5 na tela de consentimento e autorização usada duas vezes', async ({ page }) => {
  meta('F5 / voltar na tela de autorização', 'autorizar; voltar e autorizar de novo', 'Mensagem mostrada.');
  const account = await createAccount();
  await signedIn(page.context(), account);
  const reg = await (await http('/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://localhost:41399/callback'], client_name: 'Agente', token_endpoint_auth_method: 'none', grant_types: ['authorization_code'], response_types: ['code'] }) })).json() as { client_id: string };
  await page.goto(`${ORIGIN}/authorize?${new URLSearchParams({ client_id: reg.client_id, redirect_uri: 'http://localhost:41399/callback', response_type: 'code', code_challenge_method: 'S256', code_challenge: 'x'.repeat(43), scope: 'strukt', resource: `${ORIGIN}/mcp` })}`);
  const consentUrl = page.url();
  await page.reload();
  await page.getByRole('button', { name: 'Autorizar' }).click();
  await page.waitForTimeout(1000);
  await page.goto(consentUrl);
  await expect(page.locator('body')).toContainText('Volte ao agente');
  await shot(page);
});

test('C15 como em produção (GitHub ligado): conta de e-mail sem sessão chega a uma tela do Joinlet para entrar', async () => {
  meta('Produção responde github:true em /api/auth/config; mesmo caso do C02 com essa configuração', 'subir 2ª instância na porta 41110 com GitHub App fictícia; pedir autorização sem sessão; olhar para onde redireciona', 'Cabeçalho Location do /authorize (o GitHub não é chamado).');
  const { spawn } = await import('node:child_process');
  const server = spawn('bun', ['apps/web/e2e/mcp-validation/server.ts'], { cwd: ROOT, stdio: 'ignore', env: { PATH: process.env.PATH!, STRUKT_PUBLIC_URL: 'http://127.0.0.1:41110', PORT: '41110', JOINLET_DEPLOYMENT_MODE: 'cloud', JOINLET_OPTIONAL_LOGIN: '1', STRUKT_REMOTE_DB: `${ROOT}e2e-data/github-on.sqlite`, STRUKT_REMOTE_ENCRYPTION_KEY: '7'.repeat(64), STRUKT_GITHUB_APP_CLIENT_ID: 'fake-client', STRUKT_GITHUB_APP_CLIENT_SECRET: 'fake-secret' } });
  try {
    const base = 'http://127.0.0.1:41110';
    await expect.poll(() => fetch(`${base}/ready`).then(r => r.ok, () => false)).toBe(true);
    const reg = await (await fetch(`${base}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://localhost:41399/callback'], client_name: 'Agente', token_endpoint_auth_method: 'none', grant_types: ['authorization_code'], response_types: ['code'] }) })).json() as { client_id: string };
    const res = await fetch(`${base}/authorize?${new URLSearchParams({ client_id: reg.client_id, redirect_uri: 'http://localhost:41399/callback', response_type: 'code', code_challenge_method: 'S256', code_challenge: 'x'.repeat(43), scope: 'strukt', resource: `${base}/mcp` })}`, { redirect: 'manual' });
    const to = new URL(res.headers.get('location')!, base);
    note(`Sem sessão, com GitHub ligado, redireciona para ${to.host}${to.pathname}.`);
    expect(to.host).toBe('127.0.0.1:41110');
  } finally { server.kill(); }
});
