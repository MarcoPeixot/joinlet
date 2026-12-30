import { test, expect, meta, note, setup, files, manifest, missing, openApp, shot, signedIn, ORIGIN, log, type Account } from './helpers';
import type { Page } from '@playwright/test';

const nav = (page: Page) => page.getByRole('navigation', { name: 'Workspace' });
const row = (page: Page, title: string) => nav(page).getByRole('button', { name: title, exact: true });
const editor = (page: Page) => page.locator('.cm-content').first();
const doc = (ws: string, slug: string) => files(ws)[`docs/${slug}.md`] ?? '';
const BOTH = 'Tela sem F5, F5, e o banco do serviço.';
async function itemAction(page: Page, title: string, action: string) {
  await row(page, title).hover();
  await nav(page).getByRole('button', { name: `Ações de ${title}`, exact: true }).click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}
async function withDoc(page: Page) {
  const ctx = await setup();
  await ctx.agent.ok('write_doc', { title: 'Plano', markdown: '# Plano\n\nLinha inicial.\n' });
  await openApp(page, ctx.account);
  await row(page, 'Plano').click();
  await expect(editor(page)).toContainText('Linha inicial.');
  return ctx;
}
/** Types at the very end of the document. */
async function typeAtEnd(page: Page, text: string) {
  await editor(page).click();
  await page.keyboard.press('Meta+ArrowDown');
  await page.keyboard.type(text);
}
const settled = (page: Page) => page.waitForTimeout(3000);
async function reload(page: Page) { await page.reload(); await expect(nav(page)).toBeVisible(); }

test('L01 documento criado pelo agente aparece sem F5 e continua após F5', async ({ page }) => {
  meta('Agente cria documento com o app aberto', 'abrir app; write_doc; esperar a barra lateral; F5', BOTH);
  const { account, ws, agent } = await setup();
  await openApp(page, account);
  const at = Date.now();
  await agent.ok('write_doc', { title: 'Ao vivo', markdown: '# Ao vivo' });
  await expect(row(page, 'Ao vivo')).toBeVisible({ timeout: 60_000 });
  note(`Apareceu na barra lateral em ${((Date.now() - at) / 1000).toFixed(1)} s.`);
  await reload(page);
  await expect(row(page, 'Ao vivo')).toBeVisible();
  expect(doc(ws, 'ao-vivo')).toBe('# Ao vivo');
});

test('L02 edição do agente no documento aberto aparece sem F5', async ({ page }) => {
  meta('Agente altera o documento que a pessoa está lendo', 'abrir o doc; write_doc; esperar; F5', BOTH);
  const { ws, agent } = await withDoc(page);
  const at = Date.now();
  await agent.ok('write_doc', { slug: 'plano', title: 'Plano', markdown: '# Plano\n\nEscrito pelo agente.\n' });
  await expect(editor(page)).toContainText('Escrito pelo agente.', { timeout: 60_000 });
  note(`Documento aberto atualizou em ${((Date.now() - at) / 1000).toFixed(1)} s.`);
  await reload(page);
  await expect(editor(page)).toContainText('Escrito pelo agente.');
  expect(doc(ws, 'plano')).toContain('Escrito pelo agente.');
  await shot(page);
});

test('L03 edição do agente no diagrama aberto aparece sem F5', async ({ page }) => {
  meta('Agente adiciona componente ao diagrama aberto', 'abrir diagrama; apply_ops; esperar o canvas; F5', BOTH);
  const { account, ws, agent } = await setup();
  await agent.ok('create_diagram', { title: 'Mapa', ops: [{ op: 'add_node', id: 'API' }] });
  await openApp(page, account);
  await row(page, 'Mapa').click();
  const canvas = page.locator('.react-flow').first();
  await expect(canvas.getByText('API', { exact: true })).toBeVisible();
  const at = Date.now();
  await agent.ok('apply_ops', { diagram: 'mapa', summary: 'fila', ops: [{ op: 'add_node', id: 'Fila' }] });
  await expect(canvas.getByText('Fila', { exact: true })).toBeVisible({ timeout: 60_000 });
  note(`Canvas atualizou em ${((Date.now() - at) / 1000).toFixed(1)} s.`);
  await reload(page);
  await expect(canvas.getByText('Fila', { exact: true })).toBeVisible();
  expect(files(ws)['diagrams/mapa.strukt.json']).toContain('Fila');
});

test('L04 pessoa digita um documento enquanto o agente escreve outro', async ({ page }) => {
  meta('Trabalho em paralelo em documentos diferentes', 'digitar no doc aberto; write_doc de outro no meio; continuar; F5', BOTH);
  const { ws, agent } = await withDoc(page);
  await typeAtEnd(page, 'antes ');
  await agent.ok('write_doc', { title: 'Outro', markdown: '# Outro' });
  await page.keyboard.type('depois');
  await settled(page);
  await reload(page);
  await expect(editor(page)).toContainText('antes depois');
  await expect(row(page, 'Outro')).toBeVisible();
  expect(doc(ws, 'plano')).toContain('antes depois');
  expect(doc(ws, 'outro')).toBe('# Outro');
});

test('L05 agente reescreve o documento que a pessoa está digitando', async ({ page }) => {
  meta('Conflito no mesmo documento', 'agente lê o doc; pessoa digita; agente grava a versão dele (baseada na leitura antiga); F5', BOTH);
  const { ws, agent } = await withDoc(page);
  const read = (await agent.ok('get_doc', { slug: 'plano' })).text;
  await typeAtEnd(page, 'TEXTO-DA-PESSOA');
  await settled(page);
  expect(doc(ws, 'plano')).toContain('TEXTO-DA-PESSOA');
  const r = await agent.call('write_doc', { slug: 'plano', title: 'Plano', markdown: read + '\n## Seção do agente\n' });
  await settled(page);
  await reload(page);
  const final = doc(ws, 'plano');
  await shot(page);
  note(`Agente: erro=${r.error}. No fim o banco tem texto da pessoa=${final.includes('TEXTO-DA-PESSOA')}, seção do agente=${final.includes('Seção do agente')}.`);
  expect(final, 'o texto digitado pela pessoa sumiu sem aviso').toContain('TEXTO-DA-PESSOA');
});

test('L06 agente escreve enquanto a pessoa digita sem parar no mesmo documento', async ({ page }) => {
  meta('Gravação do agente no meio da digitação', 'pessoa digita 6 s; no meio o agente grava o doc inteiro', 'Banco e tela após F5.');
  const { ws, agent } = await withDoc(page);
  await editor(page).click();
  await page.keyboard.press('Meta+ArrowDown');
  const typing = page.keyboard.type('abcdefghij'.repeat(6), { delay: 100 });
  await page.waitForTimeout(2000);
  await agent.call('write_doc', { slug: 'plano', title: 'Plano', markdown: '# Plano\n\nAGENTE\n\nLinha inicial.\n' });
  await typing;
  await settled(page);
  await reload(page);
  const final = doc(ws, 'plano');
  log('final', final);
  const kept = [...'abcdefghij'.repeat(6)].length;
  note(`Texto final (${final.length} chars): ${JSON.stringify(final.slice(0, 200))}`);
  expect(final).toContain('abcdefghij'.repeat(6).slice(0, kept));
  expect(final).toContain('AGENTE');
});

test('L07 pessoa move um nó e o agente adiciona outro: os dois sobrevivem', async ({ page }) => {
  meta('Canvas editado por pessoa e agente', 'arrastar nó; apply_ops em seguida; F5', 'Layout e modelo no banco.');
  const { account, ws, agent } = await setup();
  await agent.ok('create_diagram', { title: 'Mapa', ops: [{ op: 'add_node', id: 'API' }, { op: 'add_node', id: 'Banco' }, { op: 'connect', from: 'API', to: 'Banco' }] });
  await openApp(page, account);
  await row(page, 'Mapa').click();
  const node = page.locator('.react-flow__node').filter({ hasText: 'API' }).first();
  await expect(node).toBeVisible();
  await page.waitForTimeout(1500);
  const layout = () => JSON.parse(files(ws)['diagrams/mapa.layout.json']!).nodes.API as { x: number; y: number };
  const before = layout();
  const box = (await node.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down(); await page.mouse.move(box.x + 250, box.y + 220, { steps: 8 }); await page.mouse.up();
  await settled(page);
  const moved = layout();
  expect(moved).not.toEqual(before);
  await agent.ok('apply_ops', { diagram: 'mapa', summary: 'cache', ops: [{ op: 'add_node', id: 'Cache' }] });
  await settled(page);
  await reload(page);
  note(`Posição de API: antes ${JSON.stringify(before)}, após arrastar ${JSON.stringify(moved)}, final ${JSON.stringify(layout())}.`);
  expect(layout()).toEqual(moved);
  expect(files(ws)['diagrams/mapa.strukt.json']).toContain('Cache');
});

test('L08 documento e diagrama criados vazios no navegador não quebram as escritas do agente', async ({ page }) => {
  meta('Histórico Valen: diagrama "test" vazio listado sem arquivo', 'criar documento e diagrama vazios pela barra lateral; agente gera contexto e escreve', 'Manifesto x arquivos no banco; resposta MCP.');
  const { account, ws, agent } = await setup();
  await agent.ok('generate_context');
  await openApp(page, account);
  await nav(page).getByRole('button', { name: 'Novo documento' }).click();
  await nav(page).getByRole('button', { name: 'Novo diagrama' }).first().click();
  await settled(page);
  log('manifest', manifest(ws));
  expect(missing(ws)).toEqual([]);
  await agent.ok('write_doc', { title: 'Depois', markdown: '# ok' });
});

test('L09 excluir no navegador enquanto o agente escreve não deixa item órfão nem ressuscita', async ({ page }) => {
  meta('Pessoa exclui um documento; agente escreve dentro e depois da janela de desfazer', 'excluir; write_doc em outro doc; esperar 10 s; write_doc de novo; F5', 'Manifesto, arquivos e respostas MCP.');
  const { account, ws, agent } = await setup();
  await agent.ok('write_doc', { title: 'Fica', markdown: '# Fica' });
  await agent.ok('write_doc', { title: 'Sai', markdown: '# Sai' });
  await agent.ok('generate_context');
  await openApp(page, account);
  await itemAction(page, 'Sai', 'Excluir');
  await agent.ok('write_doc', { slug: 'fica', title: 'Fica', markdown: '# Fica 2' });
  await page.waitForTimeout(10_000);
  await agent.ok('write_doc', { slug: 'fica', title: 'Fica', markdown: '# Fica 3' });
  await reload(page);
  await expect(row(page, 'Fica')).toBeVisible();
  await expect(row(page, 'Sai')).toHaveCount(0);
  expect(manifest(ws).docs.map(d => d.slug)).toEqual(['fica']);
  expect(missing(ws)).toEqual([]);
});

test('L10 excluir um diagrama no navegador e o agente continuar escrevendo', async ({ page }) => {
  meta('Excluir diagrama aberto com contexto gerado', 'excluir diagrama; esperar; agente escreve e lê', 'Banco e MCP.');
  const { account, ws, agent } = await setup();
  await agent.ok('create_diagram', { title: 'Velho', ops: [{ op: 'add_node', id: 'A' }] });
  await agent.ok('create_diagram', { title: 'Novo', ops: [{ op: 'add_node', id: 'B' }] });
  await agent.ok('generate_context');
  await openApp(page, account);
  await row(page, 'Velho').click();
  await itemAction(page, 'Velho', 'Excluir');
  await page.waitForTimeout(10_000);
  await agent.ok('write_doc', { title: 'Depois', markdown: '# ok' });
  expect(manifest(ws).diagrams.map(d => d.slug)).toEqual(['novo']);
  expect(missing(ws)).toEqual([]);
});

test('L11 desfazer a exclusão devolve o conteúdo', async ({ page }) => {
  meta('Excluir e desfazer', 'excluir; clicar Desfazer; agente lê', 'get_doc e banco.');
  const { account, agent, ws } = await setup();
  await agent.ok('write_doc', { title: 'Importante', markdown: '# Importante\n\nnão perder\n' });
  await openApp(page, account);
  await itemAction(page, 'Importante', 'Excluir');
  await page.getByRole('button', { name: /^Desfazer/ }).click();
  await settled(page);
  await reload(page);
  expect((await agent.ok('get_doc', { slug: 'importante' })).text).toContain('não perder');
  expect(missing(ws)).toEqual([]);
});

test('L12 duas abas: uma exclui, a outra (desatualizada) cria', async ({ page, context }) => {
  meta('Duas pessoas / duas abas no mesmo workspace', 'abrir duas abas; excluir na A; criar na B logo em seguida; F5 nas duas', 'Manifesto e arquivos; escrita do agente depois.');
  const { account, ws, agent } = await setup();
  await agent.ok('write_doc', { title: 'Alvo', markdown: '# Alvo' });
  await agent.ok('generate_context');
  await openApp(page, account);
  const other = await context.newPage();
  await openApp(other, account);
  await expect(row(other, 'Alvo')).toBeVisible();
  await itemAction(page, 'Alvo', 'Excluir');
  await nav(other).getByRole('button', { name: 'Novo documento' }).click();
  await page.waitForTimeout(10_000);
  await reload(page); await reload(other);
  await settled(other);
  log('manifest', manifest(ws), Object.keys(files(ws)));
  note(`"Alvo" voltou: ${manifest(ws).docs.some(d => d.slug === 'alvo')}; órfãos: ${missing(ws).join(', ') || 'nenhum'}; documentos: ${manifest(ws).docs.map(d => d.slug).join(', ')}.`);
  expect(missing(ws)).toEqual([]);
  expect(manifest(ws).docs.some(d => d.slug === 'alvo')).toBe(false);
  await agent.ok('write_doc', { title: 'Depois', markdown: '# ok' });
});

test('L13 queda de rede no navegador: digitar offline, agente escreve outro documento, voltar', async ({ page, context }) => {
  meta('Rede cai no meio da edição', 'offline; digitar; agente cria doc; online; F5', BOTH);
  const { ws, agent } = await withDoc(page);
  await context.setOffline(true);
  await typeAtEnd(page, 'DIGITADO-OFFLINE');
  await page.waitForTimeout(3000);
  await shot(page, '-offline');
  await agent.ok('write_doc', { title: 'Durante', markdown: '# Durante' });
  await context.setOffline(false);
  await expect.poll(() => doc(ws, 'plano'), { timeout: 60_000 }).toContain('DIGITADO-OFFLINE');
  await reload(page);
  await expect(editor(page)).toContainText('DIGITADO-OFFLINE');
  expect(doc(ws, 'durante')).toBe('# Durante');
});

test('L14 F5 imediatamente depois de digitar', async ({ page }) => {
  meta('F5 no pior momento', 'digitar e recarregar sem esperar', 'Tela e banco após o F5.');
  const { ws } = await withDoc(page);
  await typeAtEnd(page, 'ULTIMA-FRASE');
  page.on('dialog', d => void d.accept());
  await reload(page);
  await page.waitForTimeout(3000);
  note(`Banco tem a frase: ${doc(ws, 'plano').includes('ULTIMA-FRASE')}.`);
  expect(doc(ws, 'plano')).toContain('ULTIMA-FRASE');
});

test('L15 F5 repetido depois de escritas do agente nunca volta a um estado antigo', async ({ page }) => {
  meta('Reclamação do dono: F5 voltava estado antigo', '10 ciclos: agente grava vN e a pessoa recarrega na hora', 'Texto na tela e no banco em cada ciclo.');
  const { ws, agent } = await withDoc(page);
  const stale: string[] = [];
  for (let n = 1; n <= 10; n++) {
    await agent.ok('write_doc', { slug: 'plano', title: 'Plano', markdown: `# Plano\n\nrevisao-${n}-fim\n` });
    await reload(page);
    try { await expect(editor(page)).toContainText(`revisao-${n}-fim`, { timeout: 8000 }); }
    catch { stale.push(`ciclo ${n}: tela "${await editor(page).innerText()}", banco ${JSON.stringify(doc(ws, 'plano'))}`); }
  }
  note(stale.join(' | ') || '10 de 10 ciclos mostraram a versão nova.');
  expect(stale).toEqual([]);
});

test('L16 renomear no navegador enquanto o agente reescreve o conteúdo', async ({ page }) => {
  meta('Pessoa renomeia; agente grava com o título antigo', 'renomear; write_doc com slug e título antigo', 'Manifesto e conteúdo no banco.');
  const { ws, agent } = await withDoc(page);
  await itemAction(page, 'Plano', 'Renomear');
  const input = nav(page).getByRole('textbox').last();
  await input.fill('Plano 2027');
  await input.press('Enter');
  await settled(page);
  expect(manifest(ws).docs[0]!.title).toBe('Plano 2027');
  await agent.ok('write_doc', { slug: 'plano', title: 'Plano', markdown: '# novo conteúdo' });
  note(`write_doc exige título e sobrescreve o nome: título final "${manifest(ws).docs[0]!.title}".`);
  expect(manifest(ws).docs[0]!.title).toBe('Plano 2027');
});

test('L17 depois de excluir um documento, o que a pessoa faz em seguida continua salvo após F5', async ({ page }) => {
  meta('Reclamação do dono: F5 volta para um estado antigo', 'excluir um documento; criar outro documento, renomear um terceiro e criar um diagrama; esperar; F5', 'Barra lateral após F5, manifesto no banco e respostas HTTP do navegador.');
  const { account, ws, agent } = await setup();
  await agent.ok('write_doc', { title: 'Lixo', markdown: '# Lixo' });
  await agent.ok('write_doc', { title: 'Antigo nome', markdown: '# n' });
  await openApp(page, account);
  const failures: string[] = [];
  page.on('response', r => { if (r.request().method() === 'POST' && r.url().includes('/api/remote/workspace') && !r.ok()) failures.push(`${r.status()}`); });
  await itemAction(page, 'Lixo', 'Excluir');
  await page.waitForTimeout(1000);
  await itemAction(page, 'Antigo nome', 'Renomear');
  const input = nav(page).getByRole('textbox').last();
  await input.fill('Nome novo'); await input.press('Enter');
  await nav(page).getByRole('button', { name: 'Novo diagrama' }).first().click();
  await page.waitForTimeout(12_000);
  await shot(page, '-antes-f5');
  const statusText = (await page.locator('body').innerText()).match(/[^\n]*(salv|Tentar de novo)[^\n]*/gi)?.join(' / ') ?? '(nenhum aviso de salvamento na tela)';
  page.on('dialog', d => void d.accept());
  await reload(page);
  await page.waitForTimeout(3000);
  await shot(page, '-depois-f5');
  const m = manifest(ws);
  note(`POSTs recusados: ${failures.length} (${[...new Set(failures)].join(',')}). Aviso na tela: ${statusText}. Após F5 o banco tem: docs=${m.docs.map(d => d.title).join(', ')}; diagramas=${m.diagrams.map(d => d.title).join(', ') || 'nenhum'}.`);
  expect.soft(m.docs.map(d => d.title)).toEqual(['Nome novo']);
  expect.soft(m.diagrams).toHaveLength(1);
  await expect(row(page, 'Lixo')).toHaveCount(0);
});
