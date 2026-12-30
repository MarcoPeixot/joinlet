import { expect, test } from 'vitest';
import { createMemoryAdapter } from '../storage';
import { RepositoryEngine } from './engine';
import type { RepositoryReader } from './contracts';

function project(files: Record<string, string>, unreadable: string[] = []): RepositoryReader {
  const entries = () => Object.entries(files).map(([path, text]) => ({ path, bytes: text.length, revision: String(text.length) }));
  return { unreadable, revision: async () => JSON.stringify(entries()), list: async () => entries(), read: async (path) => files[path] ?? null };
}

test('with something unreadable, a new analysis adds and updates but removes nothing', async () => {
  const app = { 'package.json': '{"name":"loja","dependencies":{"express":"^5"}}', 'src/server.ts': "import express from 'express';\n" };
  const billing = { 'billing/package.json': '{"name":"billing","dependencies":{"stripe":"^1"}}', 'billing/pay.ts': "import Stripe from 'stripe';\n", 'billing/main.tf': 'resource "aws_sqs_queue" "pagamentos" {}\n' };
  const storage = createMemoryAdapter();
  await new RepositoryEngine(project({ ...app, ...billing }), storage).run({ name: 'loja' });
  const models = async () => Object.fromEntries(await Promise.all((await storage.list()).filter((path) => path.endsWith('.strukt.json')).map(async (path) => [path, await storage.read(path)] as const)));
  const names = (text: string) => [...text.matchAll(/"(?:id|label)": "([^"]+)"/g)].map((match) => match[1]!);
  const before = await models();
  const evidence = await storage.read('evidence.json'), board = await storage.read('board.json');

  await new RepositoryEngine(project({ ...app, 'src/cache.ts': "import { createClient } from 'redis';\n" }, ['billing/']), storage).run({ name: 'loja' });
  const after = await models();
  for (const [path, text] of Object.entries(before)) expect(names(after[path]!)).toEqual(expect.arrayContaining(names(text!)));
  expect(JSON.stringify(after).toLowerCase()).toContain('redis');
  expect(Object.keys(JSON.parse((await storage.read('evidence.json'))!).diagrams ?? JSON.parse((await storage.read('evidence.json'))!))).toEqual(Object.keys(JSON.parse(evidence!).diagrams ?? JSON.parse(evidence!)));
  expect(JSON.parse((await storage.read('board.json'))!).connections.length).toBeGreaterThanOrEqual(JSON.parse(board!).connections.length);

  // Once everything can be read again, what is really gone is removed as always.
  await new RepositoryEngine(project(app), storage).run({ name: 'loja' });
  expect((await storage.read('diagrams/repository.strukt.json'))!.toLowerCase()).not.toContain('stripe');
});
