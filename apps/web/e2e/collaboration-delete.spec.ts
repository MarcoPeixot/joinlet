import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { portugueseContext } from './support/collabHost';
import { startShareStack } from './support/shareStack';
import type { ShareStack, StackStatus } from './support/shareStack';

// An agent deletes a document someone on the local network is typing in: over the owner's `/mcp` (same process as the
// share, so the room is sealed first) and over stdio (another process, which cannot seal it).
let stack: ShareStack;
test.beforeEach(async () => { stack = await startShareStack(); });
test.afterEach(async () => { await stack?.dispose(); });

const transports = {
  stdio: () => new StdioClientTransport({ command: 'bun', args: [resolve(import.meta.dirname, '../../mcp/src/main.ts'), '--dir', stack.root] }),
  http: () => new StreamableHTTPClientTransport(new URL(`${stack.owner}/mcp`)),
};

async function trashed(slug: string): Promise<string> {
  const trash = join(stack.root, '.arch/.joinlet-trash');
  for (const id of await readdir(trash).catch(() => [])) {
    const text = await readFile(join(trash, id, `docs/${slug}.md`), 'utf8').catch(() => null);
    if (text !== null) return text;
  }
  return '';
}

const kept = (page: Page) => page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('joinlet:refused:')).map(([, value]) => value).join('\n'));

for (const [name, transport] of Object.entries(transports)) {
  test(`an agent deleting over ${name} loses nothing a guest typed`, async ({ browser }) => {
    test.setTimeout(240_000);
    const client = new Client({ name: 'e2e', version: '1' });
    await client.connect(transport());
    const call = async (tool: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name: tool, arguments: args }) as { isError?: boolean; content: { text: string }[] };
      expect(result.isError, result.content[0]?.text).toBeFalsy();
    };
    await stack.api('/api/share/start', { dir: stack.root });
    const { body } = await stack.api<StackStatus>('/api/share/invites', { name: 'Ana', role: 'edit', ttl: '1h' });
    const context = await portugueseContext(browser);
    const page = await context.newPage();
    await page.goto(body.invites.find((invite) => invite.name === 'Ana')!.url);
    for (let round = 1; round <= 5; round++) {
      await call('write_doc', { title: `Ata ${round}`, markdown: '# Ata\n\ninicio \n' });
      await page.reload();
      await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: `Ata ${round}`, exact: true }).click();
      const editor = page.locator('.cm-content');
      await editor.getByText('inicio').click();
      await page.keyboard.press('End');
      await page.evaluate(() => {
        const seen = window as unknown as { typed: string };
        seen.typed = '';
        new MutationObserver(() => {
          const line = [...document.querySelectorAll('.cm-line')].find((item) => item.textContent?.startsWith('inicio'))?.textContent;
          if (line && line.length > seen.typed.length) seen.typed = line;
        }).observe(document.body, { subtree: true, childList: true, characterData: true });
      });
      // A word every half second: the host confirms each one, and the file is still waiting for a longer pause.
      const typing = (async () => {
        for (let i = 1; i <= 8; i++) {
          await page.keyboard.type(`w${i} `);
          await page.waitForTimeout(500);
        }
      })();
      await page.waitForTimeout(1500 + Math.random() * 1000);
      await call('delete_item', { kind: 'doc', slug: `ata-${round}` });
      await typing;
      const typed = (await page.evaluate(() => (window as unknown as { typed: string }).typed)).trimEnd();
      // The room writes what it still had into the trash on its next projection.
      await expect.poll(async () => (await trashed(`ata-${round}`)).includes(typed) || (await kept(page)).includes(typed), {
        message: `round ${round}: typed …${typed.slice(-60)}`, timeout: 15_000,
      }).toBe(true);
      await page.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.startsWith('joinlet:refused:')) localStorage.removeItem(key); });
    }
    await client.close();
    await context.close();
  });
}

test('a guest whose clock is a month ahead deletes nothing from the trash', async ({ browser }) => {
  const entry = join(stack.root, '.arch/.joinlet-trash/abc');
  await mkdir(join(entry, 'docs'), { recursive: true });
  await writeFile(join(entry, 'docs/ata.md'), '# Ata\n');
  await writeFile(join(entry, 'item.json'), JSON.stringify({ kind: 'doc', slug: 'ata', title: 'Ata', deletedAt: new Date().toISOString() }));
  await stack.api('/api/share/start', { dir: stack.root });
  const { body } = await stack.api<StackStatus>('/api/share/invites', { name: 'Ana', role: 'edit', ttl: '1h' });
  const context = await portugueseContext(browser);
  const page = await context.newPage();
  await page.clock.setFixedTime(Date.now() + 31 * 86_400_000);
  await page.goto(body.invites.find((invite) => invite.name === 'Ana')!.url);
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
  await page.waitForTimeout(3000);
  expect(await trashed('ata')).toBe('# Ata\n');
  expect(await readdir(entry)).toContain('item.json');
  await context.close();
});
