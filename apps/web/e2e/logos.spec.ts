// A logo in its brand's color can be too close to the card behind it. What counts is what the screen shows: the chip, the tile
// and the picker around a logo can hide it again without any of its own code changing.
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { applyOps, emptyModel } from '@strukt/core';

/** The color right beside a logo, and how far its ink gets from it (CIE L*, 0 to 100). */
async function drawn(page: Page, logo: Locator): Promise<{ behind: string; stands: number }> {
  const { x, y, width, height } = (await logo.boundingBox())!;
  const png = await page.screenshot({ clip: { x: Math.round(x) - 1, y: Math.round(y), width: Math.round(width) + 1, height: Math.round(height) } });
  return page.evaluate(async (source) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    const lightness = (at: number) => {
      const [r, g, b] = [...data.subarray(at, at + 3)].map((value) => (value <= 10.31 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4));
      return 116 * Math.cbrt(0.2126 * r! + 0.7152 * g! + 0.0722 * b!) - 16;
    };
    const beside = Math.floor(image.height / 2) * image.width * 4;
    const behind = `#${[...data.subarray(beside, beside + 3)].map((value) => value.toString(16).padStart(2, '0')).join('')}`;
    let stands = 0;
    for (let at = 0; at < data.length; at += 4) stands = Math.max(stands, Math.abs(lightness(at) - lightness(beside)));
    return { behind, stands };
  }, `data:image/png;base64,${png.toString('base64')}`);
}

for (const { theme, icon, plate, card } of [
  { theme: 'dark', icon: 'mysql', plate: '#ffffff', card: '#151d23' },
  { theme: 'light', icon: 'tanstack', plate: '#151d23', card: '#ffffff' },
]) test(`in the ${theme} theme, ${icon} stands on a plate wherever it is drawn, and a logo that already shows does not`, async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript((value) => localStorage.setItem('strukt:theme', value), theme);
  await page.goto('/app/');
  await expect(page.locator('.react-flow__node[data-id="Kafka"]')).toBeVisible();
  const drawing = applyOps(emptyModel(), [
    { op: 'add_node', id: 'card', icon, presentation: 'card' }, { op: 'add_node', id: 'icon', icon, presentation: 'icon' }, { op: 'add_node', id: 'table', icon, presentation: 'table' },
    { op: 'add_group', id: 'group', icon }, { op: 'add_node', id: 'shape', icon, shape: 'rectangle', parentId: 'group' }, { op: 'add_node', id: 'docker', icon: 'docker', presentation: 'card' },
    { op: 'add_group', id: 'line icon', icon: 'server' }, { op: 'add_node', id: 'inside', presentation: 'card', parentId: 'line icon' },
    { op: 'set_style', set: { colorMode: 'bold' } }, { op: 'add_group', id: 'blue group', icon: 'docker', color: 'blue' }, { op: 'add_node', id: 'blue shape', icon: 'docker', shape: 'rectangle', color: 'blue', parentId: 'blue group' },
  ]);
  if (!drawing.ok) throw new Error(drawing.error.message);
  await page.evaluate(async (model) => {
    const { workspace } = await import('/src/workspace/appWorkspace.ts');
    await workspace.create('diagram', 'Logotipos', { model, layout: { nodes: {}, edges: {} } });
  }, drawing.model);
  const logo = (id: string) => page.locator(`.react-flow__node[data-id="${id}"] svg[viewBox="0 0 24 24"]`).first();

  for (const id of ['card', 'icon', 'table', 'group', 'shape']) {
    await expect.poll(async () => (await drawn(page, logo(id))).behind, { message: id }).toBe(plate);
    expect((await drawn(page, logo(id))).stands, id).toBeGreaterThan(30);
  }
  // On the card Docker's blue shows by itself: nothing but the card behind it. On a blue fill it gets the card's color.
  for (const id of ['docker', 'blue group', 'blue shape']) await expect.poll(async () => (await drawn(page, logo(id))).behind, { message: id }).toBe(card);
  expect((await drawn(page, logo('line icon'))).stands).toBeGreaterThan(30);

  await page.locator('.react-flow__node[data-id="card"]').click();
  await page.getByRole('tab', { name: 'Editar' }).click();
  await page.getByRole('button', { name: `Ícone: ${icon}` }).click();
  const chosen = page.getByRole('dialog', { name: 'Escolher ícone' }).getByRole('option', { selected: true }).first().locator('svg');
  await expect.poll(async () => (await drawn(page, chosen)).behind).toBe(plate);
  expect((await drawn(page, chosen)).stands).toBeGreaterThan(30);
});
