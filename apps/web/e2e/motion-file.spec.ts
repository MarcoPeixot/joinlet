import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { itemAction } from './sidebarMenu';

// The animations are a file of their own, asked for after the first paint. Whatever becomes of it, nothing may be left at
// the invisible start of an entrance that never plays.
const FILE = /\/motionFeatures\b/;
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: true }).first();
const panel = (page: Page, name: string) => page.getByRole('complementary', { name, exact: true });
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Workspace' });

/** Nothing above it fades it and no closed column cuts it. */
async function whole(target: Locator): Promise<void> {
  await expect(target).toBeInViewport({ ratio: 0.99 });
  await expect.poll(() => target.evaluate((element) => {
    let opacity = 1;
    for (let at: Element | null = element; at; at = at.parentElement) opacity *= Number(getComputedStyle(at).opacity);
    return opacity;
  })).toBe(1);
}

async function opens(page: Page): Promise<void> {
  await page.goto('/app/');
  await expect(page.locator('.react-flow__node[data-id="Kafka"]')).toBeVisible();
}

const FATES: [string, (route: Route) => unknown][] = [['never arrives', () => {}], ['fails to download', (route) => route.abort()]];
for (const [fate, answer] of FATES) test(`everything still opens when the file of the animations ${fate}`, async ({ page }) => {
  await page.route(FILE, answer);
  await opens(page);
  const tools = page.getByRole('toolbar', { name: 'Ferramentas do diagrama' });

  await page.locator('.react-flow__node[data-id="Kafka"]').click();
  await whole(panel(page, 'Propriedades'));

  for (const keys of ['ControlOrMeta+k', 'ControlOrMeta+,']) {
    await page.keyboard.press(keys);
    await whole(page.getByRole('dialog'));
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }

  await button(page, 'Chat com a IA').click();
  await whole(panel(page, 'Chat com a IA'));
  for (const open of [false, true]) {
    await page.keyboard.press('ControlOrMeta+b');
    await expect(sidebar(page)).toHaveCount(open ? 1 : 0);
  }
  await whole(sidebar(page));
  await tools.getByRole('button', { name: 'Mostrar/ocultar código' }).click();
  await whole(panel(page, 'Código'));

  // One bubble serves every button: it has to follow the pointer, too.
  for (const one of (await tools.getByRole('button').all()).slice(0, 3)) {
    await one.hover();
    await whole(page.getByRole('tooltip'));
    const middle = async (target: Locator) => { const box = (await target.boundingBox())!; return box.y + box.height / 2; };
    await expect.poll(async () => Math.abs(await middle(page.getByRole('tooltip')) - await middle(one))).toBeLessThan(2);
  }

  await sidebar(page).getByRole('button', { name: 'Novo documento' }).click();
  await page.keyboard.type('Plano');
  await page.keyboard.press('Enter');
  await itemAction(page, 'Plano', 'Excluir');
  await whole(page.getByRole('alert').filter({ has: button(page, 'Desfazer') }));
});

test('on a phone, the panels still open without the file of the animations', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await page.route(FILE, () => {});
  await opens(page);
  await page.locator('.react-flow__node[data-id="Kafka"]').click();
  await whole(panel(page, 'Propriedades'));
  await page.close();
});

test('the file of the animations arriving late moves nothing that is already open, and brings the animations back', async ({ page }) => {
  let arrives = () => {};
  const held = new Promise<void>((done) => { arrives = done; });
  await page.route(FILE, async (route) => { await held; await route.continue(); });
  await opens(page);
  await button(page, 'Chat com a IA').click();
  await page.getByRole('toolbar', { name: 'Ferramentas do diagrama' }).getByRole('button', { name: 'Mostrar/ocultar código' }).click();
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('dialog').getByRole('button', { name: 'Fechar' }).first().hover();
  await expect(page.getByRole('tooltip')).toBeVisible();

  // Frame by frame, everything that was ever seen of each part: one single state is a part that did not move.
  await page.evaluate(() => {
    const states: Record<string, string[]> = {};
    (function look() {
      for (const part of document.querySelectorAll('aside[aria-label], [role=dialog], [role=tooltip], nav[aria-label=Workspace], #canvas')) {
        let opacity = 1;
        for (let at: Element | null = part; at; at = at.parentElement) opacity *= Number(getComputedStyle(at).opacity);
        const box = part.getBoundingClientRect(), known = states[part.getAttribute('role') ?? part.ariaLabel ?? part.id] ??= [];
        const state = [opacity.toFixed(2), ...[box.x, box.y, box.width, box.height].map(Math.round)].join(' ');
        if (!known.includes(state)) known.push(state);
      }
      requestAnimationFrame(look);
    })();
    Object.assign(window, { states });
  });
  const states = () => page.evaluate(() => (window as unknown as { states: Record<string, string[]> }).states);
  const answered = page.waitForResponse(FILE);
  arrives();
  await answered;
  await page.waitForTimeout(700);
  const parts = await states();
  expect(Object.keys(parts).sort()).toEqual(['Chat com a IA', 'Código', 'Workspace', 'canvas', 'dialog', 'tooltip']);
  for (const [part, seen] of Object.entries(parts)) { expect(seen, part).toHaveLength(1); expect(seen[0], part).toMatch(/^1\.00 /); }

  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.evaluate(() => { delete (window as unknown as { states: Record<string, string[]> }).states.dialog; });
  await page.keyboard.press('ControlOrMeta+k');
  await expect.poll(async () => (await states()).dialog?.some((state) => /^0\.[1-9]/.test(state))).toBe(true);
  await whole(page.getByRole('dialog'));
});
