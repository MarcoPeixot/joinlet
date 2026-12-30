import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { portugueseContext, startCollabHost } from './support/collabHost';
import type { CollabHost } from './support/collabHost';

const filler = (from: number) => Array.from({ length: 40 }, (_, i) => `linha ${from + i}\n\n`).join('');
const SEED = `# Título\n\n${filler(0)}meio\n\n${filler(40)}fim\n`;

let host: CollabHost;
test.beforeEach(async () => { host = await startCollabHost({ name: 'Agente', docs: { notas: { title: 'Notas', text: SEED } } }); });
test.afterEach(async () => { await host?.dispose(); });

// An agent writes the file at the start and at the end while a person types in the middle, mid-accent.
for (const [screen, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 780 }]] as const) {
  test(`an agent writing in two places keeps the cursor, the selection, the scroll and undo (${screen})`, async ({ browser }) => {
    const context = await portugueseContext(browser);
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(host.invite);
    await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Notas' }).click();
    await page.setViewportSize(viewport);
    // On a phone the sidebar is a sheet over the document.
    if (screen === 'phone') await page.keyboard.press('ControlOrMeta+b');
    const editor = page.getByLabel('Editor do documento').locator('.cm-content');
    const line = editor.locator('.cm-line', { hasText: 'meio' });
    const file = join(host.root, '.arch', 'docs', 'notas.md');
    const disk = () => readFile(file, 'utf8');

    // The editor draws only what is near the screen: reach the middle line with the keyboard.
    await editor.click();
    await page.keyboard.press('ControlOrMeta+Home');
    for (let i = 0; i < SEED.slice(0, SEED.indexOf('meio')).split('\n').length - 1; i++) await page.keyboard.press('ArrowDown');
    await page.keyboard.press('End');
    await page.keyboard.type(' digitado');
    await expect.poll(disk).toContain('meio digitado\n');

    // Select the last word typed, with the keyboard.
    for (let i = 0; i < 'digitado'.length; i++) await page.keyboard.press('Shift+ArrowLeft');
    const selected = () => page.evaluate(() => getSelection()?.toString());
    await expect.poll(selected).toBe('digitado');
    const top = (await line.boundingBox())!.y;

    // The agent writes through the file API, which the room takes in at once, and only the start and the end change.
    const agent = async (n: number) => {
      const words = page.locator('.sk-doc-footer');
      const before = await words.textContent();
      await expect.poll(() => page.evaluate(async (n) => {
        const session = await (await fetch('/api/remote/session')).json();
        const files = await (await fetch(`/api/remote/workspace?path=docs%2Fnotas.md&repo=${encodeURIComponent(session.repo)}`)).json();
        const old: string = files.text;
        const text = old.replace(/^# Título.*/, `# Título ${n}\n\nentrada do agente ${n}`).replace(/fim.*\n$/, `fim ${n}\n`);
        const response = await fetch('/api/remote/workspace', { method: 'POST', headers: { 'content-type': 'application/json', 'x-strukt-csrf': session.csrf }, body: JSON.stringify({ repo: session.repo, path: 'docs/notas.md', text, expected: old }) });
        return response.status;
      }, n)).toBe(200);
      await expect(words).not.toHaveText(before!);
    };

    await agent(1);
    expect(await selected()).toBe('digitado');
    expect(Math.abs((await line.boundingBox())!.y - top)).toBeLessThan(2);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.type('.');
    await expect(line).toHaveText('meio digitado.');
    await page.keyboard.press('Backspace');

    // An accent being composed while the agent's text arrives.
    const cdp = await context.newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: '´', selectionStart: 1, selectionEnd: 1 });
    await expect.poll(disk).toContain('meio digitado´\n');
    await agent(2);
    await cdp.send('Input.insertText', { text: 'á' });
    await expect(line).toHaveText('meio digitadoá');
    await expect.poll(disk).toContain('meio digitadoá\n');

    // Undo takes back only what this person typed.
    for (let i = 0; i < 6; i++) await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(disk).toContain('\nmeio\n');
    expect(await disk()).toContain('entrada do agente 2');
    expect(await disk()).toContain('fim 2\n');
    await context.close();
  });
}

