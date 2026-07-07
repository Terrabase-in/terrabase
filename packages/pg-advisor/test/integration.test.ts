import { existsSync } from 'node:fs';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { adviseIndex, type QueryRunner } from '../src/index.js';

/** Cheap pre-check so we skip fast (no long testcontainers hang) when Docker is
 * plainly absent, as in this build environment. */
function dockerLikelyAvailable(): boolean {
  if (process.env['DOCKER_HOST']) return true;
  return existsSync('/var/run/docker.sock');
}

const RUN = dockerLikelyAvailable();

// The whole suite auto-skips without Docker; unit tests remain the backbone.
describe.skipIf(!RUN)('adviseIndex — integration (real Postgres via testcontainers)', () => {
  let container: StartedPostgreSqlContainer | undefined;
  let pool: pg.Pool | undefined;
  let ready = false;

  beforeAll(async () => {
    try {
      container = await new PostgreSqlContainer('postgres:16-alpine').start();
      pool = new pg.Pool({ connectionString: container.getConnectionUri() });
      await pool.query(`
        CREATE TABLE customers (id int PRIMARY KEY);
        CREATE TABLE orders (
          id int PRIMARY KEY,
          customer_id int REFERENCES customers(id),
          total numeric
        );
        INSERT INTO orders (id, customer_id, total)
          SELECT g, (g % 500), g FROM generate_series(1, 20000) g;
        ANALYZE orders;
      `);
      ready = true;
    } catch {
      ready = false; // Docker present but unusable → skip cleanly below.
    }
  }, 180_000);

  afterAll(async () => {
    await pool?.end().catch(() => undefined);
    await container?.stop().catch(() => undefined);
  });

  it('recommends an index for a filtered query (Tier-2 with HypoPG, else Tier-1)', async (ctx) => {
    if (!ready || !pool) return ctx.skip();
    const p = pool;
    const runner: QueryRunner = (text, params) => p.query(text, params);

    let hasHypopg = false;
    try {
      await p.query('CREATE EXTENSION IF NOT EXISTS hypopg');
      hasHypopg = true;
    } catch {
      hasHypopg = false; // extension not available on this image — Tier-1 path.
    }

    const recs = await adviseIndex(runner, 'SELECT * FROM orders WHERE customer_id = 42');

    expect(Array.isArray(recs)).toBe(true);
    if (hasHypopg) {
      // Tier-2: planner should adopt a hypothetical index on orders.customer_id.
      const create = recs.find((r) => r.kind === 'create-index');
      expect(create?.tier).toBe(2);
      expect(create?.columns).toContain('customer_id');
      expect(create?.estimatedCostAfter).toBeLessThan(create?.estimatedCostBefore ?? Infinity);
    } else {
      // Tier-1: orders.customer_id FK is unindexed → missing-fk-index.
      const fk = recs.find((r) => r.kind === 'missing-fk-index');
      expect(fk?.tier).toBe(1);
      expect(fk?.columns).toContain('customer_id');
    }
  }, 60_000);
});
