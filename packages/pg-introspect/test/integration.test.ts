import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { Client } from 'pg';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { inspectSchema } from '../src/index.js';

/**
 * Enable the live-Postgres suite only when we can actually reach a database:
 * an explicit `TERRABASE_TEST_DATABASE_URL`, or a working Docker daemon for
 * testcontainers. On this machine (no Docker) the probe fails and the suite
 * SKIPS cleanly — it never errors.
 */
function integrationEnabled(): boolean {
  if (process.env.TERRABASE_TEST_DATABASE_URL) return true;
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const enabled = integrationEnabled();

describe.skipIf(!enabled)('inspectSchema (integration, real Postgres)', () => {
  let container: StartedPostgreSqlContainer | undefined;
  let dsn = '';

  beforeAll(async () => {
    const external = process.env.TERRABASE_TEST_DATABASE_URL;
    if (external) {
      dsn = external;
    } else {
      const { PostgreSqlContainer } = await import('@testcontainers/postgresql');
      container = await new PostgreSqlContainer('postgres:16-alpine').start();
      dsn = container.getConnectionUri();
    }

    const client = new Client({ connectionString: dsn });
    await client.connect();
    await client.query(
      'CREATE TABLE account (id serial PRIMARY KEY, email varchar(255) NOT NULL UNIQUE)',
    );
    await client.query(
      'CREATE TABLE contact (id serial PRIMARY KEY, account_id integer NOT NULL REFERENCES account(id), note text)',
    );
    await client.query('CREATE INDEX contact_account_id_idx ON contact(account_id)');
    await client.query("INSERT INTO account (email) VALUES ('a@example.com'), ('b@example.com')");
    await client.query('ANALYZE');
    await client.end();
  }, 120_000);

  afterAll(async () => {
    if (container) await container.stop();
  });

  it('maps tables, columns, keys, indexes and row counts from a live database', async () => {
    const model = await inspectSchema({ dsn, schemas: ['public'] });

    const pub = model.schemas.find((s) => s.name === 'public');
    expect(pub).toBeDefined();

    const account = pub!.tables.find((t) => t.name === 'account')!;
    const contact = pub!.tables.find((t) => t.name === 'contact')!;
    expect(account).toBeDefined();
    expect(contact).toBeDefined();

    expect(account.primaryKey).toEqual(['id']);
    expect(account.columns.map((c) => c.name)).toEqual(['id', 'email']);
    const email = account.columns.find((c) => c.name === 'email')!;
    expect(email.type).toBe('character varying(255)');
    expect(email.nullable).toBe(false);
    expect(account.indexes.some((i) => i.unique && i.columns.includes('email'))).toBe(true);
    expect(typeof account.approxRowCount).toBe('number');

    expect(contact.foreignKeys).toContainEqual(
      expect.objectContaining({
        columns: ['account_id'],
        referencedTable: 'account',
        referencedColumns: ['id'],
      }),
    );
    expect(contact.indexes.some((i) => i.columns.includes('account_id'))).toBe(true);
  }, 120_000);
});
