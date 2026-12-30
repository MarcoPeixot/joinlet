import { test, expect, meta, note, setup, files, manifest, missing, sql, openApp, shot } from './helpers';

/**
 * The state the owner's workspace was in on 16/12: the manifest listing items whose file is not there. It is put there
 * by deleting the row in the test database (the one thing here the product did not do itself).
 */
async function broken() {
  const ctx = await setup();
  await ctx.agent.ok('write_doc', { title: 'Plano', markdown: '# Plano\n\nv1\n' });
  await ctx.agent.ok('write_doc', { title: 'Sumido', markdown: '# Sumido\n' });
  await ctx.agent.ok('create_diagram', { title: 'test', ops: [{ op: 'add_node', id: 'A' }] });
  await ctx.agent.ok('generate_context');
  sql(db => db.prepare("DELETE FROM hosted_files WHERE workspace=? AND path IN ('docs/sumido.md','diagrams/test.strukt.json')").run(ctx.ws), true);
  return ctx;
}
const HOW = 'Estado montado apagando as linhas no banco de teste (manifesto lista item sem arquivo, como no erro de 16/12).';

test('H01 escrever documento com item órfão no workspace não devolve erro depois de gravar', async () => {
  meta('Histórico Valen: write_doc respondia "Cannot generate context: missing workspace files" (9 vezes em 15)', `${HOW} Depois, write_doc em outro documento.`, 'Banco: o conteúdo foi gravado ou não, comparado com a resposta da ferramenta.');
  const { ws, agent } = await broken();
  const r = await agent.call('write_doc', { slug: 'plano', title: 'Plano', markdown: '# Plano\n\nv2 do agente\n' });
  const saved = files(ws)['docs/plano.md']!.includes('v2 do agente');
  note(`Resposta: erro=${r.error} "${r.text.slice(0, 160)}". Gravado no banco: ${saved}. Contexto atualizado: ${files(ws)['context/ARCHITECTURE.md']!.includes('v2')}.`);
  expect(saved && r.error, 'gravou e mesmo assim respondeu erro').toBe(false);
});

test('H02 repetir após o erro não duplica documentos', async () => {
  meta('Agente que recebe o erro tenta de novo', `${HOW} write_doc sem slug duas vezes (tentativa e repetição).`, 'Manifesto no banco.');
  const { ws, agent } = await broken();
  const a = await agent.call('write_doc', { title: 'Novo plano', markdown: '# Novo' });
  if (a.error) await agent.call('write_doc', { title: 'Novo plano', markdown: '# Novo' });
  const copies = manifest(ws).docs.map(d => d.slug).filter(s => s.startsWith('novo-plano'));
  note(`Documentos criados: ${copies.join(', ')}.`);
  expect(copies).toHaveLength(1);
});

test('H03 diagramas também: apply_ops e create_diagram com item órfão', async () => {
  meta('Mesmo estado, escrita de diagrama', `${HOW} create_diagram e apply_ops.`, 'Banco comparado com a resposta.');
  const { ws, agent } = await broken();
  const c = await agent.call('create_diagram', { title: 'Outro', ops: [{ op: 'add_node', id: 'X' }] });
  const created = 'diagrams/outro.strukt.json' in files(ws);
  note(`create_diagram: erro=${c.error}, arquivo gravado=${created}. ${c.text.slice(0, 160)}`);
  expect(created && c.error).toBe(false);
});

test('H04 o navegador avisa e o estado órfão se resolve pelo produto', async ({ page }) => {
  meta('A pessoa abre o workspace com item órfão', `${HOW} Abrir o app, esperar, e tentar escrever pelo agente de novo.`, 'Tela, banco e nova chamada MCP.');
  const { account, ws, agent } = await broken();
  await openApp(page, account);
  await page.waitForTimeout(4000);
  await shot(page);
  const stillMissing = missing(ws);
  const r = await agent.call('write_doc', { slug: 'plano', title: 'Plano', markdown: '# Plano\n\nv3\n' });
  const warned = await page.getByText(/não foi possível|faltando|ausente|aviso/i).count();
  note(`Órfãos depois de abrir no navegador: ${stillMissing.join(', ') || 'nenhum'}; aviso visível na tela: ${warned > 0}; agente ainda recebe erro: ${r.error}.`);
  expect(r.error, r.text).toBe(false);
});
