import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile } from './storage';
import { axeFindings } from './support/axe';

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Workspace' });
const focused = (page: Page) => page.locator('[data-editor-group][data-focused="true"]');
async function createDoc(page: Page, name: string, text: string) {
  await sidebar(page).getByRole('button', { name: 'Novo documento', exact:true }).click();
  await page.getByRole('textbox', { name: 'Nome do documento',exact:true }).fill(name);
  await page.keyboard.press('Enter');
  // By name: the previous document stays on screen while this one is being created.
  const input = focused(page).getByRole('region', { name: `Documento: ${name}`, exact: true }).locator('.cm-content');
  await expect(input).toBeVisible(); await input.fill(text);
}
test('tabs retain documents, support nested groups, close/reopen and restore after reload', async ({ page }, info) => {
  await page.goto('/app/');
  await expect(page.getByRole('tablist',{name:'Abas abertas'})).toBeVisible();
  await createDoc(page,'Primeiro','Conteúdo do primeiro');
  await createDoc(page,'Segundo','Conteúdo do segundo');
  await createDoc(page,'Terceiro','Conteúdo do terceiro');
  await expect(page.getByRole('tab',{name:'Primeiro',exact:true})).toHaveCount(1);
  await page.getByRole('tab',{name:'Primeiro',exact:true}).click();
  await expect(focused(page).locator('.cm-content:visible')).toContainText('Conteúdo do primeiro');
  await page.getByRole('tab',{name:'Segundo',exact:true}).locator('..').locator('.sk-editor-tab-close').click();
  await expect(page.getByRole('tab',{name:'Segundo',exact:true})).toHaveCount(0);
  await page.keyboard.press('Control+Shift+T');
  await expect(page.getByRole('tab',{name:'Segundo',exact:true})).toHaveCount(1);
  await focused(page).getByRole('button',{name:'Dividir à direita',exact:true}).click();
  await expect(page.locator('[data-editor-group]')).toHaveCount(2);
  await sidebar(page).getByRole('button',{name:'Primeiro',exact:true}).click();
  await expect(focused(page).locator('.cm-content:visible')).toContainText('Conteúdo do primeiro');
  await focused(page).getByRole('button',{name:'Ações do grupo',exact:true}).click();
  await page.getByRole('menuitem',{name:'Dividir abaixo',exact:true}).click();
  await expect(page.locator('[data-editor-group]')).toHaveCount(3);
  await sidebar(page).getByRole('button',{name:'Terceiro',exact:true}).click();
  await expect(focused(page).locator('.cm-content:visible')).toContainText('Conteúdo do terceiro');
  const divider = page.getByRole('separator',{name:'Redimensionar grupos de editores'}).first();
  await divider.focus(); await page.keyboard.press('ArrowRight');
  await expect(divider).toHaveAttribute('aria-valuenow','55');
  await expect.poll(()=>readFile(page,'docs/primeiro.md')).toContain('Conteúdo do primeiro');
  await page.screenshot({path:info.outputPath('editor-tabs-desktop.png')});
  await page.reload();
  await expect(page.locator('[data-editor-group]')).toHaveCount(3);
  await expect(focused(page).locator('.cm-content:visible')).toContainText('Conteúdo do terceiro');
  expect(await axeFindings(page)).toEqual([]);
});

test('moves tabs between groups and closes an empty group without deleting content', async ({ page }) => {
  await page.goto('/app/');
  await createDoc(page,'Esquerda','Preservado à esquerda');
  await focused(page).getByRole('button',{name:'Dividir à direita',exact:true}).click();
  await createDoc(page,'Direita','Preservado à direita');
  const right = focused(page);
  await right.getByRole('tab',{name:'Direita',exact:true}).click({button:'right'});
  await page.getByRole('menuitem',{name:'Mover para grupo 1',exact:true}).click();
  await expect(page.locator('[data-editor-group]')).toHaveCount(2);
  const remainingRight = page.locator('[data-editor-group]').last();
  await remainingRight.getByRole('tab',{name:'Esquerda',exact:true}).locator('..').locator('.sk-editor-tab-close').click();
  await expect(page.locator('[data-editor-group]')).toHaveCount(1);
  await expect(page.getByRole('tab',{name:'Direita',exact:true})).toBeVisible();
  await expect.poll(()=>readFile(page,'docs/direita.md')).toContain('Preservado à direita');
});

test('edits two different diagrams in split groups and keeps diagram history when switching', async ({ page }, info) => {
  await page.goto('/app/');
  await expect(page.getByRole('tablist',{name:'Abas abertas'})).toBeVisible();
  await sidebar(page).getByRole('button',{name:'Novo diagrama',exact:true}).click();
  await page.getByRole('textbox',{name:'Nome do diagrama',exact:true}).fill('Segundo mapa');
  await page.keyboard.press('Enter');
  const activeCanvas = page.locator('[data-active-canvas]');
  await expect(activeCanvas).toBeVisible();
  await activeCanvas.locator('.react-flow__pane').click({position:{x:200,y:120}});
  await page.keyboard.press('n');
  await expect(activeCanvas.locator('.react-flow__node')).toHaveCount(1);
  await focused(page).getByRole('button',{name:'Dividir à direita',exact:true}).click();
  await sidebar(page).getByRole('button',{name:'Exemplo',exact:true}).click();
  await expect(page.locator('[data-editor-group]')).toHaveCount(2);
  await expect(page.locator('.react-flow')).toHaveCount(2);
  const left = page.locator('[data-editor-group]').first();
  await left.getByRole('tab',{name:'Segundo mapa',exact:true}).click();
  await expect(activeCanvas.locator('.react-flow__node')).toHaveCount(1);
  await activeCanvas.locator('.react-flow__pane').click({position:{x:80,y:80}});
  await page.keyboard.press('Control+z');
  await expect(activeCanvas.locator('.react-flow__node')).toHaveCount(0);
  await expect(page.locator('[data-editor-group]').last().locator('.react-flow__node[data-id="Kafka"]')).toBeVisible();
  await page.screenshot({path:info.outputPath('editor-tabs-diagrams.png')});
});

test('drags a tab to an editor edge and reorders it across groups', async ({ page }) => {
  await page.goto('/app/');
  await createDoc(page,'Arrastar A','Texto A preservado');
  await createDoc(page,'Arrastar B','Texto B preservado');
  await expect.poll(()=>readFile(page,'docs/arrastar-b.md')).toBe('Texto B preservado');
  const body = focused(page).locator('.sk-editor-group-body');
  const box = (await body.boundingBox())!;
  await page.getByRole('tab',{name:'Arrastar B',exact:true}).dragTo(body,{targetPosition:{x:box.width-12,y:box.height/2}});
  await expect(page.locator('[data-editor-group]')).toHaveCount(2);
  const right = page.locator('[data-editor-group]').last();
  await expect(right.locator('.cm-content:visible')).toHaveText('Texto B preservado');
  await page.getByRole('tab',{name:'Arrastar A',exact:true}).dragTo(right.getByRole('tab',{name:'Arrastar B',exact:true}));
  await expect(right.getByRole('tab')).toHaveText(['Arrastar A','Arrastar B']);
  await right.getByRole('tab',{name:'Arrastar A',exact:true}).dragTo(right.getByRole('tab',{name:'Arrastar B',exact:true}));
  await expect(right.getByRole('tab')).toHaveText(['Arrastar B','Arrastar A']);
  await expect.poll(()=>readFile(page,'docs/arrastar-a.md')).toBe('Texto A preservado');
});

test('a single click previews in italics; a double click or an edit keeps the tab', async ({ page }) => {
  await page.goto('/app/');
  await createDoc(page, 'Alfa', 'texto alfa');
  await createDoc(page, 'Beta', 'texto beta');
  await focused(page).getByRole('button', { name: 'Ações do grupo', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Fechar todas as abas', exact: true }).click();
  const tabs = page.getByRole('tab');
  const preview = page.locator('.sk-editor-tab[data-preview]');
  const open = (name: string) => sidebar(page).getByRole('button', { name, exact: true });

  await open('Alfa').click();
  await expect(preview).toHaveText('Alfa');
  await open('Beta').click();
  await expect(tabs).toHaveText(['Beta']);
  await expect(preview.locator('.sk-editor-tab-label')).toHaveCSS('font-style', 'italic');
  await open('Beta').dblclick();
  await expect(preview).toHaveCount(0);
  await open('Alfa').click();
  await expect(tabs).toHaveText(['Beta', 'Alfa']);
  await expect(preview).toHaveText('Alfa');
  await focused(page).locator('.cm-content:visible').pressSequentially(' editado');
  await expect(preview).toHaveCount(0);
});

test('selects several items, moves them together and the folder menu stays where it opened', async ({ page }, info) => {
  await page.goto('/app/');
  for (const name of ['Alfa', 'Beta', 'Gama']) await createDoc(page, name, `texto ${name}`);
  await sidebar(page).getByRole('button', { name: 'Nova pasta de documentos', exact: true }).click();
  await page.getByRole('textbox', { name: 'Nome da pasta', exact: true }).fill('Pasta');
  await page.keyboard.press('Enter');
  const row = (name: string) => sidebar(page).getByRole('button', { name, exact: true });
  const selected = sidebar(page).locator('[data-picked]');

  await row('Alfa').click();
  await row('Gama').click({ modifiers: ['Shift'] });
  await expect(selected).toHaveCount(3);
  await row('Beta').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Pasta', exact: true }).click();
  const folder = sidebar(page).getByRole('group', { name: 'Pasta Pasta' });
  await expect(folder.locator('[data-item]')).toHaveCount(3);
  await expect(folder).toHaveCSS('border-left-width', '1px');

  // The regression: the menu used to jump to the corner once the pointer left the folder row.
  const trigger = sidebar(page).getByRole('button', { name: 'Ações da pasta Pasta', exact: true });
  // The "…" only exists while the folder row is hovered.
  await sidebar(page).locator('button[aria-expanded]', { hasText: 'Pasta3' }).hover();
  await trigger.click();
  const menu = page.getByRole('menu');
  await page.waitForTimeout(400); // let the opening scale animation settle
  const before = (await menu.boundingBox())!;
  await page.getByRole('menuitem', { name: 'Excluir pasta', exact: true }).hover();
  await page.waitForTimeout(300);
  expect((await menu.boundingBox())!).toEqual(before);
  expect(before.y).toBeGreaterThan(100);
  await page.screenshot({ path: info.outputPath('sidebar-selection.png') });
  await page.keyboard.press('Escape');

  await row('Alfa').click({ modifiers: ['ControlOrMeta'] });
  await row('Beta').click({ modifiers: ['ControlOrMeta'] });
  await page.keyboard.press('Delete');
  await expect(row('Alfa')).toHaveCount(0);
  await expect(row('Beta')).toHaveCount(0);
});

test('presenting with the sidebar closed uses the whole window', async ({ page }) => {
  await page.goto('/app/');
  await expect(page.locator('.react-flow__node').first()).toBeVisible();
  await page.keyboard.press('ControlOrMeta+b');
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toHaveCount(0);
  await page.keyboard.press('p');
  await expect(page.getByRole('region', { name: 'Apresentação' })).toBeVisible();
  await expect.poll(async () => (await page.locator('#canvas').boundingBox())!.x).toBe(0);
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await page.locator('#canvas').boundingBox())!.x).toBeGreaterThan(30); // the rail is back
});

test('by default there is no panels button, panels open from the command palette and the workspace menu is short', async ({ page }) => {
  await page.goto('/app/');
  await page.evaluate(() => localStorage.removeItem('joinlet:panels-button'));
  await page.reload();
  await expect(page.locator('.react-flow__node').first()).toBeVisible();
  await expect(page.getByRole('button', { name: /^Painéis/ })).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('Painel: Fluxos');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('complementary', { name: 'Fluxos' })).toBeVisible();
  await page.getByRole('button', { name: 'Menu do workspace' }).click();
  await expect(page.getByRole('menuitem', { name: 'Configurações do workspace', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Renomear workspace', exact: true })).toHaveCount(0);
  expect(await page.getByRole('menuitemcheckbox').count()).toBeLessThanOrEqual(2);
});

test('in a narrow split group the tab shrinks to the room the top bar leaves instead of being cut off', async ({ page }) => {
  await page.goto('/app/');
  await expect(page.locator('.react-flow__node').first()).toBeVisible();
  await focused(page).getByRole('button', { name: 'Dividir à direita', exact: true }).click();
  await expect(page.locator('[data-editor-group]')).toHaveCount(2);
  const strip = page.locator('[data-corner] .sk-editor-tabs'), tab = page.locator('[data-corner] .sk-editor-tab').first();
  const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  // The top bar sits over the right group's strip: narrow the window until the strip is a bit narrower than the tab.
  let room = 0;
  for (let width = 1700; width >= 1000 && !(room > 88 && room < 118); width -= 20) {
    await page.setViewportSize({ width, height: 800 });
    await settle();
    room = (await strip.boundingBox())!.width;
  }
  expect(room).toBeGreaterThan(88);
  expect(room).toBeLessThan(118);
  const box = (await strip.boundingBox())!, inner = (await tab.boundingBox())!;
  expect(inner.x + inner.width).toBeLessThanOrEqual(box.x + box.width + 1);
});
