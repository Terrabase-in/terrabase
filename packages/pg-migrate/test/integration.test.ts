import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client } from 'pg';
import {
  computeChecksum,
  initLedger,
  applyMigration,
  LEDGER_TABLE,
  type SqlExecutor,
} from '../src/index.js';
import { makeReport } from './helpers.js';

// Real-Postgres proof. Auto-skips when Docker is unavailable (as in this
// environment): we attempt to start the container in beforeAll and, on failure,
// mark the tests skipped at runtime rather than failing the suite.
let container: StartedPostgreSqlContainer | undefined;
let client: Client | undefined;
let exec: SqlExecutor | undefined;
let skipReason: string | undefined;

beforeAll(async () => {
  if (process.env['SKIP_DB_TESTS']) {
    skipReason = 'SKIP_DB_TESTS set';
    return;
  }
  try {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    const c = new Client({ connectionString: container.getConnectionUri() });
    await c.connect();
    client = c;
    exec = { query: (text, params) => c.query(text, params) };
  } catch (err) {
    skipReason = `Docker unavailable: ${err instanceof Error ? err.name : 'error'}`;
  }
}, 180_000);

afterAll(async () => {
  await client?.end();
  await container?.stop();
});

describe('integration: real Postgres apply + ledger', () => {
  it('inits the ledger, applies a safe migration, and persists an applied row', async (ctx) => {
    const e = exec;
    const c = client;
    if (!e || !c) {
      ctx.skip(skipReason ?? 'Docker unavailable');
      return;
    }

    await initLedger(e);

    const sql = 'CREATE TABLE demo (id int PRIMARY KEY)';
    const row = await applyMigration(e, {
      proposalId: 'itest-1',
      sql,
      expectedChecksum: computeChecksum(sql),
      report: makeReport('ok'),
      force: false,
      approvedBy: 'itest',
      lockTimeoutMs: 5000,
      statementTimeoutMs: 30000,
      readOnly: false,
    });

    expect(row.status).toBe('applied');
    expect(row.proposal_id).toBe('itest-1');
    expect(row.applied_at).toBeInstanceOf(Date);

    // The migration actually ran against the real database.
    const demo = await c.query('SELECT to_regclass($1) AS reg', ['demo']);
    expect(demo.rows[0]?.reg).toBe('demo');

    // The ledger row persisted with status 'applied'.
    const led = await c.query(`SELECT status FROM ${LEDGER_TABLE} WHERE proposal_id = $1`, [
      'itest-1',
    ]);
    expect(led.rows).toHaveLength(1);
    expect(led.rows[0]?.status).toBe('applied');
  }, 180_000);
});
