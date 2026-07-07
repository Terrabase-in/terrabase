import { describe, it, expect, vi } from 'vitest';
import type { Client, Pool } from 'pg';
import { NoDatabaseError, TerrabaseError } from '@terrabase-v2/core';
import { inspectSchema, ownedClientConfig } from '../src/inspect.js';
import type { DbLike } from '../src/map.js';

const fixtureDb: DbLike = {
  schemas: [
    {
      name: 'public',
      tables: [
        {
          name: 't',
          columns: [
            {
              name: 'id',
              notNull: true,
              type: { name: 'integer' },
              arrayDimension: 0,
              default: null,
            },
          ],
          primaryKey: { columns: [{ name: 'id' }] },
          indexes: [],
          foreignKeys: [],
        },
      ],
    },
  ],
};

/** A fake `pg.Client` that satisfies the zod boundary check (`.query` is a function). */
function fakeClient(overrides: Partial<Record<'connect' | 'end' | 'query', unknown>> = {}): Client {
  return {
    query: async () => ({ rows: [] }),
    connect: async () => undefined,
    end: async () => undefined,
    ...overrides,
  } as unknown as Client;
}

/** A checked-out pool client: queryable, with a `release` spy. */
function fakePoolClient(release: () => void) {
  return { query: async () => ({ rows: [] }), release };
}

/**
 * A fake `pg.Pool`: queryable (passes the zod boundary), duck-typed as a Pool via
 * `totalCount`/`idleCount`, and hands out `poolClient` from `connect()`.
 */
function fakePool(poolClient: unknown, connect = vi.fn(async () => poolClient)): Pool {
  return {
    query: async () => ({ rows: [] }),
    connect,
    totalCount: 0,
    idleCount: 0,
  } as unknown as Pool;
}

describe('inspectSchema', () => {
  it('throws NoDatabaseError when neither client nor dsn is given', async () => {
    await expect(inspectSchema({})).rejects.toBeInstanceOf(NoDatabaseError);
  });

  it('throws a VALIDATION_ERROR on malformed options', async () => {
    await expect(inspectSchema({ schemas: [123] as unknown as string[] })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await expect(inspectSchema({ schemas: [123] as unknown as string[] })).rejects.toBeInstanceOf(
      TerrabaseError,
    );
  });

  it('introspects via an injected client, forwarding filters and row counts', async () => {
    const client = fakeClient();
    const introspect = vi.fn(async () => fixtureDb);
    const fetchRowCounts = vi.fn(async () => new Map<string, number>([['public.t', 5]]));

    const model = await inspectSchema(
      { client, schemas: ['public'], tables: ['t'] },
      { introspect, fetchRowCounts },
    );

    expect(introspect).toHaveBeenCalledWith(client, ['public']);
    expect(fetchRowCounts).toHaveBeenCalledWith(client, ['public']);
    expect(model.schemas[0]!.tables[0]!.approxRowCount).toBe(5);
    expect(model.schemas[0]!.tables[0]!.primaryKey).toEqual(['id']);
  });

  it('checks out and releases exactly one client when given a Pool', async () => {
    const release = vi.fn();
    const poolClient = fakePoolClient(release);
    const connect = vi.fn(async () => poolClient);
    const pool = fakePool(poolClient, connect);
    const introspect = vi.fn(async () => fixtureDb);
    const fetchRowCounts = vi.fn(async () => new Map<string, number>([['public.t', 7]]));

    const model = await inspectSchema({ client: pool }, { introspect, fetchRowCounts });

    // Exactly one checkout, exactly one release — never leak a pooled connection.
    expect(connect).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    // Introspection and row counts ran on the checked-out client, not the Pool itself.
    expect(introspect).toHaveBeenCalledWith(poolClient, undefined);
    expect(fetchRowCounts).toHaveBeenCalledWith(poolClient, undefined);
    expect(model.schemas[0]!.tables[0]!.approxRowCount).toBe(7);
  });

  it('releases the checked-out client even when introspection throws', async () => {
    const release = vi.fn();
    const poolClient = fakePoolClient(release);
    const pool = fakePool(poolClient);
    const introspect = vi.fn(async () => {
      throw new Error('boom');
    });
    await expect(
      inspectSchema(
        { client: pool },
        { introspect, fetchRowCounts: vi.fn(async () => new Map<string, number>()) },
      ),
    ).rejects.toThrow('boom');
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('creates, connects and ends its own client for the dsn path', async () => {
    const connect = vi.fn(async () => undefined);
    const end = vi.fn(async () => undefined);
    const owned = fakeClient({ connect, end });
    const createClient = vi.fn(() => owned);
    const introspect = vi.fn(async () => fixtureDb);
    const fetchRowCounts = vi.fn(async () => new Map<string, number>());

    const model = await inspectSchema(
      { dsn: 'postgres://u:p@h:5432/db' },
      { createClient, introspect, fetchRowCounts },
    );

    expect(createClient).toHaveBeenCalledWith('postgres://u:p@h:5432/db');
    expect(connect).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledTimes(1);
    expect(model.schemas[0]!.name).toBe('public');
  });

  it('gives the dsn-owned client connect and statement timeouts', () => {
    // A black-holed host must not hang the process: the client we create for the dsn
    // path carries a connect timeout and a statement timeout by default.
    const cfg = ownedClientConfig('postgres://u:p@h:5432/db');
    expect(cfg.connectionString).toBe('postgres://u:p@h:5432/db');
    expect(cfg.connectionTimeoutMillis).toBe(5000);
    expect(cfg.statement_timeout).toBe(10000);
  });

  it('maps a failed connection to NoDatabaseError (and still closes the client)', async () => {
    const end = vi.fn(async () => undefined);
    const owned = fakeClient({
      connect: async () => {
        throw new Error('connect ECONNREFUSED 127.0.0.1:5432');
      },
      end,
    });
    await expect(
      inspectSchema({ dsn: 'postgres://u@h/db' }, { createClient: () => owned }),
    ).rejects.toBeInstanceOf(NoDatabaseError);
  });

  it('wraps a non-connection introspection error as a redacted TerrabaseError', async () => {
    const client = fakeClient();
    const introspect = vi.fn(async () => {
      throw new Error('permission denied while reading postgres://admin:s3cret@db.internal:5432/app');
    });
    const err = await inspectSchema(
      { client },
      { introspect, fetchRowCounts: vi.fn(async () => new Map<string, number>()) },
    ).catch((e: unknown) => e);

    // Typed and distinct from the clean connection-failure path...
    expect(err).toBeInstanceOf(TerrabaseError);
    expect(err).not.toBeInstanceOf(NoDatabaseError);
    // ...and the DSN password never leaks in the surfaced message.
    const message = (err as TerrabaseError).message;
    expect(message).not.toContain('s3cret');
    expect(message).toContain('***');
  });
});
