import { z } from 'zod';
import { Client, Pool } from 'pg';
import type { ClientConfig, PoolClient } from 'pg';
import pgStructure from 'pg-structure';
import { NoDatabaseError, TerrabaseError, redactDsn, safeConnectionInfo } from '@terrabase-v2/core';
import { mapDb, type DbLike } from './map.js';
import type { SchemaModel } from './model.js';

/** A node-postgres `Client` or `Pool` — what a caller may hand us via `opts.client`. */
type PgConnection = Client | Pool;

/**
 * Anything we can run queries on: a `Client`, a `Pool`, or a `PoolClient` we checked
 * out of a `Pool` ourselves. Introspection and the row-count query accept any of these.
 */
type PgQueryable = Client | Pool | PoolClient;

/**
 * Distinguish a `Pool` from a `Client`. Both expose `.query`/`.connect`, so we key off
 * the numeric checkout counters a `Pool` has and a `Client` does not; `instanceof` covers
 * real pools directly, the duck-type covers fakes without importing pg internals.
 */
function isPool(conn: PgConnection): conn is Pool {
  return conn instanceof Pool || typeof (conn as { totalCount?: unknown }).totalCount === 'number';
}

/** Validate the pg client/pool structurally — enough that `pg-structure` can query with it. */
const pgConnectionSchema = z.custom<PgConnection>(
  (value): boolean =>
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { query?: unknown }).query === 'function',
  { message: 'client must be a pg Client or Pool' },
);

/** Zod schema for `inspectSchema` options — the boundary between callers and this package. */
const OptionsSchema = z.object({
  /** An already-configured pg `Client`/`Pool`. Preferred over `dsn`; never closed by us. */
  client: pgConnectionSchema.optional(),
  /** A connection string. A dedicated `Client` is opened and closed for the call. */
  dsn: z.string().min(1, 'dsn must be a non-empty connection string').optional(),
  /** Restrict introspection to these schemas. */
  schemas: z.array(z.string().min(1)).optional(),
  /** Restrict the result to these table names (across the included schemas). */
  tables: z.array(z.string().min(1)).optional(),
});

/** Options accepted by {@link inspectSchema}. */
export type InspectSchemaOptions = z.infer<typeof OptionsSchema>;

/** Injectable collaborators; all default to real implementations. Overridden in unit tests. */
export interface InspectDeps {
  /** Reverse-engineer the schema. Defaults to `pg-structure`. */
  introspect?: (
    client: PgQueryable | string,
    includeSchemas: string[] | undefined,
  ) => Promise<DbLike>;
  /** Fetch `pg_class` row estimates keyed by `"<schema>.<table>"`. Defaults to a live query. */
  fetchRowCounts?: (
    client: PgQueryable,
    schemas: string[] | undefined,
  ) => Promise<Map<string, number>>;
  /** Build an owned `Client` for the `dsn` path. Defaults to `new Client({ connectionString })`. */
  createClient?: (dsn: string) => Client;
}

/**
 * Config for the dedicated `Client` we open on the `dsn` path. The timeouts matter for
 * graceful degradation: without `connectionTimeoutMillis` a black-holed host would hang
 * the connect forever, and without `statement_timeout` a wedged introspection query would
 * hang the call. Applied only to the client WE own — never to a caller-provided client.
 * Exported for unit testing; not part of the package's public API (see `index.ts`).
 */
export function ownedClientConfig(dsn: string): ClientConfig {
  return {
    connectionString: dsn,
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
  };
}

const defaultIntrospect = (
  client: PgQueryable | string,
  includeSchemas: string[] | undefined,
): Promise<DbLike> =>
  // `keepConnection` stops pg-structure from closing a connection we own the lifecycle of.
  // The `as Client` narrows our accepted `Pool` onto pg-structure's published type; it
  // duck-types the client on `.query`/`.connect` at runtime, so a Pool is fine.
  pgStructure(
    client as Client | string,
    includeSchemas ? { includeSchemas, keepConnection: true } : { keepConnection: true },
  );

interface RowCountRow {
  schema: string;
  name: string;
  estimate: number | string;
}

const defaultFetchRowCounts = async (
  client: PgQueryable,
  schemas: string[] | undefined,
): Promise<Map<string, number>> => {
  const filters = [
    "c.relkind IN ('r', 'p')",
    "n.nspname NOT IN ('pg_catalog', 'information_schema')",
    "n.nspname NOT LIKE 'pg\\_toast%'",
  ];
  const params: unknown[] = [];
  if (schemas && schemas.length > 0) {
    params.push(schemas);
    filters.push(`n.nspname = ANY($${params.length})`);
  }
  const sql = `SELECT n.nspname AS schema, c.relname AS name, c.reltuples AS estimate
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE ${filters.join(' AND ')}`;

  const result = await client.query(sql, params);
  const counts = new Map<string, number>();
  for (const row of result.rows as RowCountRow[]) {
    const estimate = Number(row.estimate);
    // reltuples is `-1` for a table never analyzed (PG14+); only report real estimates.
    if (Number.isFinite(estimate) && estimate >= 0) {
      counts.set(`${row.schema}.${row.name}`, Math.round(estimate));
    }
  }
  return counts;
};

function isConnectionError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { code?: unknown }).code;
  if (
    typeof code === 'string' &&
    /^E(CONNREFUSED|NOTFOUND|HOSTUNREACH|TIMEDOUT|CONNRESET)$/.test(code)
  ) {
    return true;
  }
  return /cannot connect|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|getaddrinfo|connection refused/i.test(
    err.message,
  );
}

function connectionMessage(dsn: string): string {
  const { host, port, database } = safeConnectionInfo(dsn);
  const target = database
    ? `database "${database}" at ${host ?? 'localhost'}:${port ?? '5432'}`
    : 'the database';
  return `Cannot connect to ${target}.`;
}

/**
 * Introspect a live PostgreSQL database into the compact {@link SchemaModel}.
 *
 * Validates `opts` with zod at the boundary. Requires either a `client`/`dsn`; with neither
 * (or an unreachable server) it throws {@link NoDatabaseError} rather than crashing. A `client`
 * the caller owns is never closed; a `dsn` opens and closes a dedicated `Client`. Results are
 * filtered to the requested `schemas`/`tables` and annotated with `pg_class` row estimates.
 */
export async function inspectSchema(
  opts: InspectSchemaOptions,
  deps: InspectDeps = {},
): Promise<SchemaModel> {
  const parsed = OptionsSchema.safeParse(opts);
  if (!parsed.success) {
    throw new TerrabaseError(
      'VALIDATION_ERROR',
      `Invalid inspectSchema options: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
    );
  }
  const validated = parsed.data;

  const introspect = deps.introspect ?? defaultIntrospect;
  const fetchRowCounts = deps.fetchRowCounts ?? defaultFetchRowCounts;
  const createClient = deps.createClient ?? ((dsn: string) => new Client(ownedClientConfig(dsn)));

  const introspectAndMap = async (client: PgQueryable): Promise<SchemaModel> => {
    const db = await introspect(client, validated.schemas);
    const rowCounts = await fetchRowCounts(client, validated.schemas);
    return mapDb(db, {
      schemas: validated.schemas,
      tables: validated.tables,
      rowCounts,
    });
  };

  // Normalize whatever escapes the introspection step into this package's typed,
  // redacted error surface: our own errors pass through, connection failures degrade to
  // NoDatabaseError, and anything else is wrapped so a raw driver error (which may embed
  // the DSN with its password) never reaches the caller unredacted. Coded NO_DATABASE —
  // the database could not be usefully read — but a plain TerrabaseError, distinct from
  // the clean-connection NoDatabaseError, carrying the specific (redacted) cause.
  const surface = (err: unknown): never => {
    if (err instanceof TerrabaseError) throw err;
    if (isConnectionError(err)) throw new NoDatabaseError();
    const raw = err instanceof Error ? err.message : String(err);
    throw new TerrabaseError('NO_DATABASE', redactDsn(raw));
  };

  if (validated.client !== undefined) {
    const conn = validated.client;
    // A `Pool` needs a checked-out client we release ourselves: pg-structure would call
    // `pool.connect()` and never release it (we pass `keepConnection`), leaking a pooled
    // connection per call until the pool is exhausted. A `Client` is used as-is.
    if (isPool(conn)) {
      const checkedOut = await conn.connect();
      try {
        return await introspectAndMap(checkedOut);
      } catch (err) {
        return surface(err);
      } finally {
        checkedOut.release();
      }
    }
    try {
      return await introspectAndMap(conn);
    } catch (err) {
      return surface(err);
    }
  }

  if (validated.dsn !== undefined) {
    const owned = createClient(validated.dsn);
    try {
      await owned.connect();
    } catch {
      await owned.end().catch(() => undefined);
      throw new NoDatabaseError(connectionMessage(validated.dsn));
    }
    try {
      return await introspectAndMap(owned);
    } catch (err) {
      return surface(err);
    } finally {
      await owned.end().catch(() => undefined);
    }
  }

  throw new NoDatabaseError();
}
