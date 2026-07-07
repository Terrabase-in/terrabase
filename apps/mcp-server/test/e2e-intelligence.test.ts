import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client } from 'pg';
import { initLedger, type SqlExecutor } from '@terrabase-v2/pg-migrate';
import { createLlmClient, type ChatFn } from '@terrabase-v2/llm';
import type { ActivityRecord } from '@terrabase-v2/core';
import { buildServer } from '../src/server.js';
import { createProposalStore } from '../src/proposals.js';
import { makeConfig, ephemeralOnly } from './helpers.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';

// Full loop against a REAL ephemeral Postgres: English intent -> (faked Qwen)
// draft -> deterministic analyze -> apply -> assert DB changed -> assert an
// activity record was written. Auto-skips when Docker is unavailable.
let container: StartedPostgreSqlContainer | undefined;
let client: Client | undefined;
let exec: SqlExecutor | undefined;
let skipReason: string | undefined;

// A fake "Qwen" that drafts SQL for the intent, then answers the plan call.
function fakeQwen(): ChatFn {
  let call = 0;
  return () => {
    call += 1;
    const content =
      call === 1
        ? JSON.stringify({ sql: 'CREATE TABLE widgets (id int primary key);' })
        : JSON.stringify({
            summary: 'Creates the widgets table.',
            bestPractices: ['Add a primary key'],
            steps: ['CREATE TABLE widgets'],
            risks: [],
          });
    return Promise.resolve({ message: { content } });
  };
}

beforeAll(async () => {
  if (process.env['SKIP_DB_TESTS']) {
    skipReason = 'SKIP_DB_TESTS set';
    return;
  }
  try {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    const uri = ephemeralOnly(container.getConnectionUri());
    const c = new Client({ connectionString: uri });
    await c.connect();
    client = c;
    exec = { query: (text, params) => c.query(text, params) };
    await initLedger(exec);
  } catch (err) {
    skipReason = `Docker unavailable: ${err instanceof Error ? err.name : 'error'}`;
  }
}, 180_000);

afterAll(async () => {
  await client?.end();
  await container?.stop();
});

describe('intelligence e2e (ephemeral PG)', () => {
  it('intent -> draft -> analyze -> apply lands on the DB and logs activity', async (ctx) => {
    const e = exec;
    const c = client;
    if (!e || !c) {
      ctx.skip(skipReason ?? 'Docker unavailable');
      return;
    }

    const records: ActivityRecord[] = [];
    const server = buildServer({
      config: makeConfig(),
      proposals: createProposalStore(),
      llm: createLlmClient({ chat: fakeQwen(), model: 'fake' }),
      executor: e,
      activity: (r) => void records.push(r),
      now: () => '2026-07-08T00:00:00.000Z',
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    const mcp = new McpClient({ name: 't', version: '0.0.0' });
    await mcp.connect(ct);

    const proposed = (await mcp.callTool({
      name: 'propose_migration',
      arguments: { intent: 'create a widgets table' },
    })) as unknown as { structuredContent: { proposalId: string; approvalToken: string } };
    const { proposalId, approvalToken } = proposed.structuredContent;

    const applied = (await mcp.callTool({
      name: 'apply_migration',
      arguments: { proposalId, approvalToken },
    })) as unknown as { isError?: boolean; structuredContent: { status: string } };
    expect(applied.isError).toBeFalsy();
    expect(applied.structuredContent.status).toBe('applied');

    const check = await c.query(
      "SELECT to_regclass('public.widgets') AS t",
    );
    expect((check.rows[0] as { t: string | null }).t).toBe('widgets');

    expect(records.some((r) => r.tool === 'propose_migration' && r.status === 'proposed')).toBe(true);

    await mcp.close();
  });
});
