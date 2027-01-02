import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';

test.use({ storageState: { cookies: [], origins: [] } });
test('analytics is opt-in, minimizes payloads, measures edits and supports revocation', async ({ page, context }) => {
  let consent: string | null = null;
  await context.route('**/telemetry/consent',route=>{if(route.request().method()==='POST')consent=route.request().postDataJSON().consent;return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({version:2,consent})});});
  const events: Array<Record<string,string>> = [];
  await context.route('**/app/**', async route => {
    if (route.request().resourceType() !== 'document') return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace('<head>', '<head><meta name="strukt-mode" content="browser-preview"><meta name="joinlet-analytics" content="/telemetry"><meta name="joinlet-analytics-source" content="editor">') });
  });
  await context.route('**/telemetry', route => { events.push(route.request().postDataJSON()); return route.fulfill({ status: 202, contentType: 'application/json', body: '{"accepted":true}' }); });
  await page.goto('/app/?lang=en');
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Allow analytics', exact: true })).toBeVisible();
  expect(events).toHaveLength(0);
  await page.getByRole('button', { name: 'Allow analytics', exact: true }).click();
  await expect.poll(() => events.map(event=>event.event)).toContain('editor_ready');
  expect(events.map(event=>event.event)).not.toContain('editor_edited');
  await page.getByRole('button', { name: 'Workspace menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New workspace', exact: true }).click();
  await expect.poll(() => events.map(event=>event.event)).toContain('workspace_limit_viewed');
  await page.getByRole('button', { name: 'Continue in my workspace', exact: true }).click();
  await page.getByText('Create document', { exact: true }).click();
  await page.getByRole('textbox', { name: 'Document name', exact: true }).fill('Sensitive internal document');
  await page.getByRole('textbox', { name: 'Document name', exact: true }).press('Enter');
  expect(events.map(event=>event.event)).not.toContain('editor_edited');
  const editor=page.getByRole('group',{name:'Document editor',exact:true}).locator('.cm-content');
  await editor.click();await page.keyboard.type('Sensitive internal content that must stay private.');
  await expect.poll(() => events.map(event=>event.event)).toContain('editor_edited');
  await expect.poll(() => events.map(event=>event.event)).toContain('content_saved');
  for (const event of events) {
    expect(event.version).toBe(2);expect(event.event_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.stringify(event)).not.toMatch(/Sensitive|internal|private/);
    expect(event.source).toBe('editor');
  }
  const visitor=events[0]!.visitor;
  await page.reload();
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
  await expect.poll(() => events.filter(event=>event.event==='editor_ready').length).toBe(2);
  expect(events.at(-1)!.visitor).toBe(visitor);
  await page.getByRole('button',{name:'Privacy',exact:true}).click();
  await page.getByRole('button',{name:'Decline analytics',exact:true}).click();
  await expect(page.getByRole('button',{name:'Privacy',exact:true})).toBeVisible();
  const count=events.length;
  await page.reload();
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
  expect(events).toHaveLength(count);
  expect(await page.evaluate(()=>localStorage.getItem('joinlet:analytics:v2'))).not.toContain('visitor');
});


test('documentation is opt-in and measures guide and editor CTA without search text',async({page,context})=>{
  const events:Array<Record<string,unknown>>=[];let consent:string|null=null;
  await context.route('**/docs/en/**',async route=>{if(route.request().resourceType()!=='document')return route.continue();const response=await route.fetch();return route.fulfill({response,body:(await response.text()).replace('<head>','<head><meta name="joinlet-analytics" content="/telemetry"><meta name="joinlet-analytics-source" content="site">')});});
  await context.route('**/telemetry/consent',route=>{if(route.request().method()==='POST')consent=route.request().postDataJSON().consent;return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({version:2,consent})});});
  await context.route('**/telemetry',route=>{events.push(route.request().postDataJSON());return route.fulfill({status:202,body:'{}'});});
  await page.goto('/docs/en/installation/?utm_source=github');await page.getByRole('button',{name:'Allow analytics',exact:true}).click();
  await expect.poll(()=>events.length).toBe(1);expect(events[0]).toMatchObject({page:'docs',guide:'installation',utm_source:'github'});
  await page.getByRole('link',{name:'Open app ↗',exact:true}).first().click();
  await expect.poll(()=>events.map(e=>e.event)).toContain('editor_cta_clicked');
});

test('a local refusal survives a failed consent write and a stale shared grant',async({page,context})=>{
  const events:Array<Record<string,unknown>>=[];
  await context.route('**/app/**',async route=>{if(route.request().resourceType()!=='document')return route.continue();const response=await route.fetch();return route.fulfill({response,body:(await response.text()).replace('<head>','<head><meta name="strukt-mode" content="browser-preview"><meta name="joinlet-analytics" content="/telemetry"><meta name="joinlet-analytics-source" content="editor">')});});
  await context.route('**/telemetry/consent',route=>route.fulfill({status:route.request().method()==='POST'?503:200,contentType:'application/json',body:JSON.stringify({version:2,consent:'allowed'})}));
  await context.route('**/telemetry',route=>{events.push(route.request().postDataJSON());return route.fulfill({status:202,body:'{}'});});
  await page.goto('/app/?lang=en');await expect(page.getByRole('button',{name:'Privacy',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Privacy',exact:true}).click();await page.getByRole('button',{name:'Decline analytics',exact:true}).click();
  const count=events.length;await page.reload();await expect(page.getByRole('navigation',{name:'Workspace',exact:true})).toBeVisible();
  expect(events).toHaveLength(count);expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('joinlet:analytics:v2')!).consent)).toBe('declined');
});

/** The app as published, and what a later publish changes in it; `meta` goes with every page. */
async function publishes(context: BrowserContext, meta = '') {
  let published = 1;
  await context.route('**/app/**', async (route) => {
    const { accept } = route.request().headers();
    if (!accept?.startsWith('text/html')) return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace('<head>', `<head>${meta}<script type="module" src="/assets/app-${published}.js"></script>`) });
  });
  await context.route('**/assets/app-*.js', (route) => route.fulfill({ contentType: 'text/javascript', body: '' }));
  /** Publishes `version`; the page finds out as it does when the person comes back to the tab. */
  return async (version: number, page: Page) => {
    published = version;
    const asked = page.waitForResponse((response) => response.request().headers().accept === 'text/html');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await asked;
  };
}
/** Its centre and its corners, with nothing over them; a round button has its corners further in. */
const inReach = (target: Locator, [across, down] = [0.06, 0.12]) => expect.poll(() => target.evaluate((element, [across, down]) => {
  const { x, y, width, height } = element.getBoundingClientRect();
  return [[0.5, 0.5], [across!, down!], [1 - across!, down!], [across!, 1 - down!], [1 - across!, 1 - down!]].every(([right, below]) => element.contains(document.elementFromPoint(x + width * right!, y + height * below!)));
}, [across, down])).toBe(true);

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 664 }]) test(`the notice of a new version and the question about analytics are both in reach at ${viewport.width} px`, async ({ page, context }) => {
  await page.setViewportSize(viewport);
  const publish = await publishes(context, '<meta name="joinlet-analytics" content="/telemetry"><meta name="joinlet-analytics-source" content="editor">');
  await context.route('**/telemetry/consent', (route) => route.fulfill({ json: { version: 2, consent: null } }));
  await page.goto('/app/?lang=en');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await expect(button('Allow analytics')).toBeVisible();
  await publish(2, page);
  for (const name of ['Reload', 'Allow analytics', 'Decline analytics']) await inReach(button(name));
  await button('Decline analytics').click();
  for (const name of ['Reload', 'Privacy', 'Dismiss warning']) await inReach(button(name));
  // A window goes over the notice. It takes the clicks of everything else, so what is on top only shows with them back.
  await page.keyboard.press('ControlOrMeta+,');
  await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toBeVisible();
  expect(await page.locator('[role=status]', { hasText: 'new version of Joinlet' }).evaluate((notice) => {
    notice.style.pointerEvents = 'auto';
    const { x, y, width, height } = notice.getBoundingClientRect();
    return notice.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  })).toBe(false);
  await page.keyboard.press('Escape');
  await button('Reload').click();
  await expect(button('Privacy')).toBeVisible();
  await expect(button('Reload')).toHaveCount(0);
});

test('the small privacy button leaves the chat\'s send button free', async ({ page, context }) => {
  await publishes(context, '<meta name="joinlet-analytics" content="/telemetry"><meta name="joinlet-analytics-source" content="editor">');
  await context.route('**/telemetry/consent', (route) => route.fulfill({ json: { version: 2, consent: 'declined' } }));
  await page.goto('/app/?lang=pt-BR');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await expect(button('Privacidade')).toBeVisible();
  await button('Chat com a IA').click();
  await page.getByRole('textbox', { name: 'Mensagem para a IA' }).fill('O que há neste diagrama?');
  const [privacy, send] = [await button('Privacidade').boundingBox(), await button('Enviar').boundingBox()];
  expect(privacy!.y).toBeGreaterThan(send!.y + send!.height);
  await inReach(button('Privacidade'));
});

const notice = (tab: Page) => tab.getByRole('status').filter({ hasText: 'Há uma versão nova do Joinlet.' });
for (const viewport of [{ width: 1440, height: 900 }, { width: 1100, height: 620 }, { width: 390, height: 664 }]) test(`the notice of a new version leaves the chat's send button free and stays closed at ${viewport.width} px`, async ({ page, context }) => {
  await page.setViewportSize(viewport);
  const publish = await publishes(context);
  await page.goto('/app/?lang=pt-BR');
  await expect(page.locator('.react-flow__node[data-id="Kafka"]')).toBeVisible();
  const other = await context.newPage();
  await other.goto('/app/?lang=pt-BR');
  await page.getByRole('button', { name: 'Chat com a IA' }).click();
  await page.getByRole('textbox', { name: 'Mensagem para a IA' }).fill('O que há neste diagrama?');
  await publish(2, page);
  await expect(notice(page)).toBeVisible();
  await inReach(page.getByRole('button', { name: 'Enviar', exact: true }), [0.2, 0.2]);
  for (const name of ['Recarregar', 'Fechar']) await inReach(notice(page).getByRole('button', { name, exact: true }));
  await notice(page).getByRole('button', { name: 'Fechar' }).click();
  await expect(notice(page)).toHaveCount(0);
  // Closed for that version: neither coming back to the tab nor another tab brings it up again. The next one does.
  for (const tab of [page, other]) {
    await publish(2, tab);
    await tab.waitForTimeout(150);
    await expect(notice(tab)).toHaveCount(0);
  }
  await publish(3, page);
  await expect(notice(page)).toBeVisible();
});

test('the notice of a new version stays closed in a browser with no room to remember it, and waits for a presentation to end', async ({ page, context }) => {
  await context.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'joinlet:closed-version') throw new DOMException('full', 'QuotaExceededError');
      set.call(this, key, value);
    };
  });
  const publish = await publishes(context);
  await page.goto('/app/?lang=pt-BR');
  await expect(page.locator('.react-flow__node[data-id="Kafka"]')).toBeVisible();
  await page.getByRole('button', { name: 'Apresentar (P)' }).click();
  await expect(page.locator('#canvas')).toHaveAttribute('data-presenting', 'true');
  await publish(2, page);
  await page.waitForTimeout(150);
  await expect(notice(page)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(notice(page)).toBeVisible();
  await notice(page).getByRole('button', { name: 'Fechar' }).click();
  await publish(2, page);
  await page.waitForTimeout(150);
  await expect(notice(page)).toHaveCount(0);
});
