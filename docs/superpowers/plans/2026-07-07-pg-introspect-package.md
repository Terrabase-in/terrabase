# Plan — `@terrabase-v2/pg-introspect`

_Date: 2026-07-07. Branch: `build/pg-introspect`. Style mirrors the pg-ast plan._

## Goal

Turn a live PostgreSQL database into a **compact, LLM-friendly JSON schema model**
(schemas → tables → columns / primary key / indexes / foreign keys / approximate row
counts) for the `inspect_schema` MCP tool and for feeding schema context to the LLM.
The heavy lifting (catalog querying) is delegated to `pg-structure`; our job is a faithful,
compact projection plus graceful degradation when no database is reachable.

## Architecture

Separate **pure mapping** from the **live connection** so the mapper is fully unit-tested
offline against hand-built fixtures, and the live adapter is the only DB-touching part.

```
src/model.ts    zod SchemaModelSchema + inferred types (the compact output shape)
src/map.ts      PgStructureLike narrow interface + mapDb() pure mapper + formatColumnType()
src/inspect.ts  inspectSchema() live path: acquire pg client → pg-structure → mapDb
src/index.ts    public exports
```

- `mapDb(db: DbLike, opts?)` is **pure**: `DbLike → SchemaModel`. Row counts and schema/table
  filters are injected via `opts`, so no DB is needed to test it.
- `inspectSchema(opts, deps?)` owns the connection lifecycle and injects `pg-structure` +
  a `pg_class` row-count query into the pure mapper. Both are injectable for offline tests.

## Tech Stack

- `pg-structure@7.15.3` (MIT) — reverse-engineers the DB into a typed object graph.
- `pg@^8` — driver; used to own a `Client` for the DSN path and to run the reltuples query.
- `zod@4` — validates `inspectSchema` options at the boundary and defines the output schema.
- `@terrabase-v2/core` — `NoDatabaseError`, `TerrabaseError` ('VALIDATION_ERROR').
- `@testcontainers/postgresql@12` (dev) — real-PG integration test, auto-skipped w/o Docker.

## Ground-truth note (pg-structure real API)

Captured by reading the installed `.d.ts` under
`node_modules/.pnpm/pg-structure@7.15.3/.../dist` (NOT guessed):

- `pgStructure(client?, options?)` → `Promise<Db>`; duck-types the client on `.query`/`.connect`
  (`getConnectedPgClient`), tolerates an already-connected client, honors `options.includeSchemas`
  (string | string[]) and `options.keepConnection` (don't close a caller-owned client).
- `Db.schemas: IndexableArray<Schema>` (an `Array` subclass → iterable / assignable to `readonly[]`).
- `Schema.name`, `Schema.tables: IndexableArray<Table>`.
- `Table.name`, `.columns: IndexableArray<Column>`, `.indexes: IndexableArray<Index>`,
  `.primaryKey: PrimaryKey | undefined`, `.foreignKeys: IndexableArray<ForeignKey>`.
- `Column.name`, `.notNull: boolean`, `.type: Type` (`Type.name` is the friendly SQL name,
  e.g. `"character varying"`), `.length?: number`, `.precision?: number`, `.scale?: number`,
  `.arrayDimension: number`, `.default: number | boolean | string | null`, `.isGenerated`.
- `Index.name`, `.isUnique: boolean`, `.columns: IndexableArray<Column>`.
- `PrimaryKey.columns: IndexableArray<Column>`.
- `ForeignKey.name`, `.columns`, `.referencedTable: Table`, `.referencedColumns`.
- **No** `reltuples`/row-count accessor exists → `approxRowCount` is populated only on the live
  path from a `pg_class` query and injected into the pure mapper.

`PgStructureLike` (in `map.ts`) declares **exactly** this subset; the real `Db` is structurally
assignable to it, so the live adapter needs no cast.

## Context

- Env has NO Docker and NO Postgres → unit tests are the definition of done; the integration
  test must auto-skip (docker probe + `TERRABASE_TEST_DATABASE_URL`).
- Never log raw DSNs (use core's redaction if logging is ever added; this package does not log).
- TS strict: `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`,
  relative `.js` imports.

## SchemaModel shape

```
SchemaModel = { schemas: Schema[] }
Schema  = { name: string; tables: Table[] }
Table   = { name; columns: Column[]; primaryKey?: string[]; indexes: Index[];
            foreignKeys: ForeignKey[]; approxRowCount?: number }
Column  = { name; type: string; nullable: boolean; default?: string }
Index   = { name; columns: string[]; unique: boolean }
ForeignKey = { name?; columns: string[]; referencedTable: string; referencedColumns: string[] }
```

## TDD tasks (unit by unit)

1. **model.ts** — `SchemaModelSchema` (zod) + inferred types.
   - test: a representative model round-trips through `SchemaModelSchema.parse`;
     optional fields (`default`, `primaryKey`, `approxRowCount`, FK `name`) may be omitted;
     bad input (missing `nullable`, wrong types) is rejected.
2. **map.ts** — `formatColumnType()` + `mapDb()`.
   - test `formatColumnType`: plain type, `varchar(255)`, `numeric(6,2)`, array `text[]`.
   - test `mapDb`: full fixture (columns/nullable/default, PK, unique+non-unique indexes, FK,
     injected row counts) → assert exact model AND that it parses via `SchemaModelSchema`;
     schema filter; table filter; empty DB → `{ schemas: [] }`.
3. **inspect.ts** — `inspectSchema(opts, deps?)`.
   - test: no `client`/`dsn` → throws `NoDatabaseError`.
   - test: invalid opts (e.g. `schemas: [123]`) → `TerrabaseError` 'VALIDATION_ERROR'.
   - test: `client` path with injected introspect + row-count → returns mapped model, filters
     forwarded.
   - test: `dsn` path creates a client via injected `createClient`, connects, ends it, returns model.
   - test: connect failure → `NoDatabaseError`.
4. **index.ts** — public exports (`inspectSchema`, `mapDb`, `SchemaModelSchema`, types, `PgStructureLike`).
5. **integration test** (`test/integration.test.ts`) — testcontainers PG with 2 tables + FK +
   index; `inspectSchema({ dsn })`; assert model. `describe.skipIf` on (no Docker AND no
   `TERRABASE_TEST_DATABASE_URL`) → SKIPS cleanly here.

## Definition of done

`pnpm test` (units pass, integration skips), `pnpm typecheck`, `pnpm lint`, `pnpm build` all green
from `packages/pg-introspect/`.
