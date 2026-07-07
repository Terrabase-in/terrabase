import { Client } from 'pg';
import { redactDsn } from '@terrabase-v2/core';
import type { SqlExecutor } from '@terrabase-v2/pg-migrate';
import type { QueryRunner } from '@terrabase-v2/pg-advisor';

/** The one query primitive every DB collaborator is built from. */
export type QueryFn = (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }>;

/** Live DB collaborators plus a shutdown hook, all bound to one backend session. */
export interface DbResources {
  executor: SqlExecutor;
  runner: QueryRunner;
  close(): Promise<void>;
}

/**
 * Derive the executor and runner from a single query fn. They deliberately share
 * ONE session: `apply_migration` issues `BEGIN … COMMIT` as separate calls, and
 * HypoPG index advice creates session-scoped hypothetical indexes across several
 * calls — both are only correct on a stable connection, never a pool that may
 * hand each call a different backend.
 */
export function resourcesFromQuery(query: QueryFn): { executor: SqlExecutor; runner: QueryRunner } {
  return {
    executor: { query: (text, params) => query(text, params) },
    runner: (text, params) => query(text, params),
  };
}

/**
 * Open a dedicated write/read client for `databaseUrl`. Returns `undefined` when
 * no URL is configured OR the connection cannot be established — the server then
 * degrades gracefully (DB-backed tools raise `NoDatabaseError`, `propose(sql)`
 * still parses and analyzes offline). Connection failures are logged to stderr,
 * redacted, never to stdout.
 */
export async function createDbResources(
  databaseUrl: string | undefined,
): Promise<DbResources | undefined> {
  if (!databaseUrl) return undefined;

  const client = new Client({ connectionString: databaseUrl });
  try {
    await client.connect();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[terrabase] database unavailable, continuing offline:', redactDsn(message));
    await client.end().catch(() => undefined);
    return undefined;
  }

  const query: QueryFn = (text, params) => client.query(text, params);
  const { executor, runner } = resourcesFromQuery(query);
  return { executor, runner, close: () => client.end() };
}
