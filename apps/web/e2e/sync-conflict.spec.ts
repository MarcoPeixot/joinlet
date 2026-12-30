// The conflict notice in a real browser, against a scripted `/api/repositories`.
import { test, expect } from '@playwright/test';

test('shows both versions before a choice, the new one when it changed, and offers the way back', async ({ page }) => {
  let cloud = 'texto do Joinlet', version = 'v1', state: 'conflict' | 'chosen' = 'conflict';
  const connection = () => ({ id: 'c1', kind: 'local', phase: 'paused', conflicts: state === 'conflict' ? ['docs/a.md'] : [], discarded: state === 'chosen' ? ['docs/a.md'] : [] });
  const sent: unknown[] = [];
  await page.route('**/api/repositories**', async (route) => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path.endsWith('/conflicts/undo')) return route.fulfill({ json: connection() });
    if (path.endsWith('/conflicts')) {
      const seen = { path: 'docs/a.md', cloud, folder: 'texto da pasta', version, whole: false };
      if (request.method() === 'GET') return route.fulfill({ json: seen });
      const body = request.postDataJSON() as { version: string };
      sent.push(body);
      if (body.version !== version) return route.fulfill({ status: 409, json: seen });
      state = 'chosen';
      return route.fulfill({ json: connection() });
    }
    return route.fulfill({ json: path === '/api/repositories' ? { connections: [connection()] } : connection() });
  });
  await page.goto('/app/?lang=pt-BR');
  const keep = page.getByRole('button', { name: 'Manter a da pasta' });
  await expect(page.getByText('A pasta e o Joinlet mudaram o mesmo ponto', { exact: false })).toBeVisible({ timeout: 30_000 });
  await expect(keep).toBeHidden();
  await page.getByText('Ver as duas versões e escolher').click();
  await expect(page.getByText('texto do Joinlet')).toBeVisible();
  await expect(page.getByText('texto da pasta')).toBeVisible();
  // Someone else writes while the person is reading.
  cloud = 'texto novo do agente'; version = 'v2';
  await keep.click();
  await expect(page.getByText('Uma das versões mudou enquanto você olhava', { exact: false })).toBeVisible();
  await expect(page.getByText('texto novo do agente')).toBeVisible();
  await keep.click();
  await expect(page.getByText('A outra versão de .arch/docs/a.md está guardada.')).toBeVisible();
  await page.getByRole('button', { name: 'Voltar para a outra versão' }).click();
  // The version that was in use is now the one kept aside.
  await expect(page.getByText('A outra versão de .arch/docs/a.md está guardada.')).toBeVisible();
  expect(sent).toEqual([{ path: 'docs/a.md', choice: 'folder', version: 'v1' }, { path: 'docs/a.md', choice: 'folder', version: 'v2' }]);
});

test('tells the second screen that the conflict was already resolved, and how', async ({ page }) => {
  let open = true;
  const connection = () => ({ id: 'c1', kind: 'local', phase: 'paused', conflicts: open ? ['docs/a.md'] : [], discarded: open ? [] : ['docs/a.md'] });
  await page.route('**/api/repositories**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/conflicts')) {
      if (route.request().method() === 'GET') return route.fulfill({ json: { path: 'docs/a.md', cloud: 'do Joinlet', folder: 'da pasta', version: 'v1', whole: false } });
      // Someone else chose while this screen was looking.
      open = false;
      return route.fulfill({ status: 410, json: { path: 'docs/a.md', resolved: true, text: 'o que ficou valendo' } });
    }
    return route.fulfill({ json: path === '/api/repositories' ? { connections: [connection()] } : connection() });
  });
  await page.goto('/app/?lang=pt-BR');
  await page.getByText('Ver as duas versões e escolher').click({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Manter a do Joinlet' }).click();
  await expect(page.getByText('O conflito em .arch/docs/a.md já foi resolvido em outra tela. Ficou assim:')).toBeVisible();
  await expect(page.getByText('o que ficou valendo')).toBeVisible();
  await expect(page.getByText('Não foi possível resolver o conflito', { exact: false })).toHaveCount(0);
});
