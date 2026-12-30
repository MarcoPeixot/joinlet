import { expect, test } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { diagramJson, portugueseContext } from './support/collabHost';
import { startShareStack } from './support/shareStack';
import type { ShareStack } from './support/shareStack';
import { realFolder } from './support/realFolder';

// An agent writes the folder around a save of the person's: what it wrote reaches the screen. Needs the web build.
let stack: ShareStack;
const at = (name: string) => join(stack.root, '.arch', name);
const json = async (name: string) => JSON.parse(await readFile(at(name), 'utf8')) as Record<string, any>;
test.beforeEach(async () => {
  stack = await startShareStack();
  execFileSync('git', ['init', '--quiet'], { cwd: stack.root });
  await writeFile(at('diagrams/mapa.strukt.json'), diagramJson(['Web', 'API']));
});
test.afterEach(async () => { await stack?.dispose(); });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Workspace' });
const row = (page: Page, title: string) => nav(page).getByRole('button', { name: title, exact: true });

async function open(browser: Browser, kind: 'motor' | 'pasta') {
  const context = await portugueseContext(browser);
  if (kind === 'motor') await context.addInitScript((root) => localStorage.setItem('strukt:repo', root), await realpath(stack.root));
  const page = await context.newPage();
  if (kind === 'pasta') await realFolder(page, stack.root);
  await page.goto(kind === 'motor' ? `${stack.owner}/app/?lang=pt-BR` : `http://localhost:${new URL(test.info().project.use.baseURL!).port}/app/?lang=pt-BR`);
  if (kind === 'pasta') {
    await nav(page).getByRole('button', { name: 'Menu do workspace' }).click();
    await page.getByRole('menuitem', { name: /Abrir pasta/ }).click();
  }
  await expect(row(page, 'Mapa')).toBeVisible();
  return { context, page };
}

/** The agent's write to another file than the person's: an item renamed, and one more node or card. */
async function agent(what: string, n: number) {
  if (what === 'documento') await writeFile(at('docs/notas.md'), `# Notas\n\nagente ${n}\n`);
  if (what === 'diagrama') await writeFile(at('diagrams/mapa.strukt.json'), diagramJson(['Web', 'API', `Agente${n}`]));
  if (what === 'lista') {
    const manifest = await json('strukt.json');
    manifest.docs[0].title = `Agente ${n}`;
    await writeFile(at('strukt.json'), JSON.stringify(manifest));
  }
  if (what === 'visão geral') await writeFile(at('board.json'), JSON.stringify({ version: 1, sections: [], connections: [], cards: [{ id: 'n1', kind: 'note', text: `agente ${n}`, x: 0, y: 0, w: 200, h: 160 }] }));
}

/** What the person saves meanwhile, and how to see that the agent's write is on screen (or the banner is). */
async function person(page: Page, what: string) {
  if (what === 'diagrama') {
    await row(page, 'Notas').click();
    const editor = page.getByLabel('Editor do documento').locator('.cm-content');
    await editor.click();
    await page.keyboard.press('ControlOrMeta+End');
    return {
      save: async () => { await page.keyboard.type('x'); await expect.poll(() => readFile(at('docs/notas.md'), 'utf8')).toContain('x'); },
      look: async () => { await row(page, 'Mapa').click(); },
      shows: (n: number) => page.locator(`.react-flow__node[data-id="Agente${n}"]`),
    };
  }
  await row(page, 'Mapa').click();
  const node = page.locator('.react-flow__node[data-id="Web"]');
  await expect(node).toBeVisible();
  return {
    save: async () => {
      const before = await readFile(at('diagrams/mapa.layout.json'), 'utf8').catch(() => '');
      const box = (await node.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 30, box.y + box.height / 2 + 60, { steps: 5 });
      await page.mouse.up();
      await expect.poll(() => readFile(at('diagrams/mapa.layout.json'), 'utf8').catch(() => '')).not.toBe(before);
    },
    look: async () => {
      if (what === 'documento') await row(page, 'Notas').click();
      if (what === 'visão geral') await nav(page).getByRole('button', { name: /^(Overview|Visão geral)/ }).click();
    },
    shows: (n: number) => what === 'documento' ? page.getByLabel('Editor do documento').getByText(`agente ${n}`)
      : what === 'lista' ? row(page, `Agente ${n}`) : page.getByText(`agente ${n}`),
  };
}

for (const kind of ['motor', 'pasta'] as const) for (const what of ['documento', 'diagrama', 'lista', 'visão geral']) {
  test(`${kind}: ${what} written by an agent around a save reaches the screen`, async ({ browser }) => {
    test.setTimeout(400_000);
    let n = 0;
    for (const when of ['antes', 'depois'] as const) for (const gap of [0, 100, 300, 800, 2000]) {
      await test.step(`${when} ${gap} ms`, async () => {
        n++;
        const { context, page } = await open(browser, kind);
        const it = await person(page, what);
        await page.waitForTimeout(1000);
        if (when === 'antes') {
          await agent(what, n);
          await page.waitForTimeout(gap);
          await it.save();
        } else {
          await it.save();
          await page.waitForTimeout(gap);
          await agent(what, n);
        }
        await it.look();
        const banner = page.getByRole('button', { name: 'Recarregar', exact: false }).first();
        // By itself: a banner raised because it crossed the save goes away once the save is done.
        await expect(it.shows(n).first(), `${when} ${gap} ms`).toBeVisible({ timeout: kind === 'motor' ? 5000 : 10_000 });
        await expect(banner, `${when} ${gap} ms`).toHaveCount(0);
        await context.close();
      });
    }
  });
}
