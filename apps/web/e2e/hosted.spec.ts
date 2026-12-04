import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
let process: ChildProcess, origin: string;
test.beforeAll(async () => {
  process = spawn(
    "bun",
    [new URL("./fixtures/hosted.ts", import.meta.url).pathname],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let stderr = "";
  process.stderr!.on("data", (chunk) => {
    stderr += chunk;
  });
  origin = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error(stderr || "Hosted fixture did not start.")),
      15_000,
    );
    process.stdout!.once("data", (chunk) => {
      clearTimeout(timer);
      resolve(String(chunk).trim());
    });
    process.once("exit", (code) => {
      clearTimeout(timer);
      reject(Error(`Fixture exited ${code}: ${stderr}`));
    });
  });
});
test.afterAll(async () => {
  if (process && process.exitCode === null && !process.killed) {
    process.kill("SIGTERM");
    await new Promise<void>((resolve) => process.once("exit", () => resolve()));
  }
});
test("signs in from the browser, saves workspace settings and releases a persistent guest link", async ({
  page,
  browser,
}) => {
  await page.route("**/auth/login", async (route) => {
    const response = await route.fetch({ maxRedirects: 0 });
    const state = new URL(response.headers().location!).searchParams.get(
      "state",
    );
    await route.fulfill({
      response,
      headers: {
        ...response.headers(),
        location: `${origin}/github/callback?code=test&state=${state}`,
      },
    });
  });
  await page.goto(`${origin}/app/?lang=en`);
  await expect(
    page.getByRole("button", { name: "Continue with GitHub" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Continue with GitHub" }).click();
  await expect(page).toHaveURL(`${origin}/app/`);
  await expect(
    page.getByRole("button", { name: "Share workspace", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Settings (⌘,)" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();
  await settings
    .getByRole("button", { name: "Workspace", exact: true })
    .click();
  await settings
    .getByLabel("Workspace name", { exact: true })
    .fill("Cloud team");
  await settings.getByRole("button", { name: "Save changes" }).click();
  await expect(
    settings.getByText("Workspace updated.", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Share workspace", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Settings (⌘,)" }).click();
  await settings
    .getByRole("button", { name: "Workspace", exact: true })
    .click();
  await expect(
    settings.getByLabel("Workspace name", { exact: true }),
  ).toHaveValue("Cloud team");
  await settings.getByRole("button", { name: "Close settings" }).click();
  await page
    .getByRole("button", { name: /Share workspace|Share/, exact: false })
    .first()
    .click();
  const share = page.getByRole("dialog", { name: "Share workspace" });
  await expect(share).toBeVisible();
  await share
    .getByRole("button", { name: "Enable collaboration link" })
    .click();
  const url = await share
    .getByRole("textbox", { name: "Join link" })
    .inputValue();
  expect(url).toMatch(/\/join\//);
  await expect(share).not.toContainText("cloudflared");
  const guest = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    }),
    guestPage = await guest.newPage();
  await guestPage.goto(url);
  await expect(
    guestPage.getByText("Cloud team", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    guestPage.getByRole("button", { name: "Continue with GitHub" }),
  ).toHaveCount(0);
  await guest.close();
});

test('Cloud collaboration keeps an icon response valid across remote revision notifications', async ({page}) => {
  await page.route('**/auth/login', async route => {
    const response=await route.fetch({maxRedirects:0});
    const state=new URL(response.headers().location!).searchParams.get('state');
    await route.fulfill({response,headers:{...response.headers(),location:`${origin}/github/callback?code=test&state=${state}`}});
  });
  await page.goto(`${origin}/app/?lang=en`);
  await page.getByRole('button',{name:'Continue with GitHub'}).click();
  await page.getByRole('button',{name:'New diagram',exact:true}).click();
  await page.getByRole('textbox',{name:/diagram/i}).fill('Icon flow');
  await page.keyboard.press('Enter');
  const add=page.getByRole('button',{name:'Add node (N)',exact:true});
  await expect(add).toBeEnabled();
  await add.click();
  await expect.poll(()=>page.locator('.react-flow__node').count()).toBeGreaterThan(0);
  let release!:()=>void;
  let nodeId='', diagramSlug='';
  await page.route('**/api/ai/chat', async route=>{
    const {parseDiagramJson}=await import('@strukt/json');
    const target=route.request().postDataJSON().target;
    diagramSlug=target.slug;
    const model=parseDiagramJson(target.content).model;
    nodeId=model.order.find(id=>model.elements[id]?.kind==='node')!;
    await new Promise<void>(resolve=>{release=resolve;});
    await route.fulfill({contentType:'application/x-ndjson',body:[{t:'Change prepared.'},{edit:{kind:'diagram',summary:'Icons added.',ops:[{op:'update',id:nodeId,set:{icon:'git-branch'}}]}},{done:true}].map(event=>JSON.stringify(event)).join('\n')+'\n'});
  });
  await page.getByRole('button',{name:'AI chat',exact:true}).click();
  const panel=page.getByRole('complementary',{name:'AI chat',exact:true});
  await panel.getByRole('textbox',{name:'Message to AI'}).fill('Add icons to the nodes');
  await panel.getByRole('button',{name:'Send',exact:true}).click();
  await expect.poll(()=>!!release).toBe(true);
  // An unrelated file write advances the same host revision polled by the filesystem watcher.
  await page.evaluate(async()=>{
    const session=await (await fetch('/api/remote/session')).json();
    const old=await (await fetch(`/api/remote/workspace?repo=${encodeURIComponent(session.repo)}&path=board.json`)).json();
    const response=await fetch('/api/remote/workspace',{method:'POST',headers:{'content-type':'application/json','x-strukt-csrf':session.csrf},body:JSON.stringify({repo:session.repo,path:'board.json',text:old.text??'{"version":1,"positions":{}}',expected:old.text??null})});
    if(!response.ok)throw Error(`Revision fixture: ${response.status}`);
  });
  // The adapter caches revisions for 15 seconds; a focus event forces a watcher check afterwards.
  await page.clock.install();
  await page.clock.fastForward(20_000);
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  release();
  await expect(panel.getByText('Icons added.',{exact:true})).toBeVisible();
  await expect(panel.getByRole('alert')).toHaveCount(0);
  const savedIcon = async () => {
    const json = await page.evaluate(async slug => {
      const session=await (await fetch('/api/remote/session')).json();
      const response=await fetch(`/api/remote/workspace?repo=${encodeURIComponent(session.repo)}&path=${encodeURIComponent(`diagrams/${slug}.strukt.json`)}`);
      return (await response.json()).text;
    },diagramSlug);
    const {parseDiagramJson}=await import('@strukt/json');
    return parseDiagramJson(json).model.elements[nodeId]?.icon;
  };
  await expect.poll(savedIcon,{timeout:10_000}).toBe('git-branch');
  await page.reload();
  await expect(add).toBeEnabled();
  expect(await savedIcon()).toBe('git-branch');
});
