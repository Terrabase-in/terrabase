# Plan — `@terrabase-v2/pg-migrate`

_Date: 2026-07-07. Branch: `build/pg-migrate`. Package: `packages/pg-migrate`._

## Goal

Build the append-only **audit ledger** + **transactional apply** package for terrabase-v2.
It owns the *apply* half of the two-phase, approval-gated flow (design §6/§7): verify a
stored proposal is unmodified (checksum), gate on the safety verdict, then apply every
statement inside one transaction with `lock_timeout`/`statement_timeout`, recording the
outcome (applied / failed) in an append-only ledger table. Secrets are never logged; DB
errors are redacted before persisting.

The package must be **fully unit-testable offline** (no Docker, no live Postgres here):
all DB access goes through a tiny `SqlExecutor` interface that a recording fake satisfies,
so we assert the exact statement sequence. A single testcontainers integration test covers
the real-DB path and auto-skips when Docker is absent.

## Architecture

Apply orchestration is DB-agnostic: it depends only on `SqlExecutor`
(`query(text, params?) => Promise<{ rows: unknown[] }>`), which both a real `pg.Client`
and the recording fake satisfy. Pure logic (checksum, gate) has no I/O.

```
src/executor.ts   SqlExecutor interface (minimal surface pg.Client satisfies)
src/checksum.ts   computeChecksum(sql) — sha256 over normalized SQL (pure)
src/gate.ts       gate(report, opts) — pure verdict/approval truth table (throws)
src/ledger.ts     ledgerDDL(), initLedger(exec), LedgerRow zod schema + row parse,
                  recordProposed / recordApplied / recordFailed insert helpers
src/apply.ts      applyMigration(exec, args) — checksum → gate → BEGIN … COMMIT/ROLLBACK
src/index.ts      public exports
```

Dependency arrows: `apply` → `checksum`, `gate`, `ledger`, `executor`, `@terrabase-v2/core`.

## Tech Stack

- `pg` (`^8`) — the driver whose `Client` satisfies `SqlExecutor` in production; not
  imported by apply logic (only its type shape is mirrored). `@types/pg` dev-only.
- `zod` (`^4`) — validate the `SafetyReport` and ledger row shapes at the boundary.
- `node:crypto` — sha256 for the checksum.
- `@terrabase-v2/core` — `SafetyReport`(+Schema), `Severity`, typed errors
  (`TerrabaseError`, `ReadOnlyError`), `redactDsn`. Reused, never re-implemented.
- `@testcontainers/postgresql` (dev) — one real-PG integration test, auto-skips.
- Build/test: tsup (ESM), tsc strict, eslint (root config), vitest.

## Ground-truth note

Confirm before coding against it: `pg`'s `Client.query(text, params?)` resolves to a
`QueryResult` whose `.rows` is an array. Read `node_modules/@types/pg/index.d.ts` after
install to verify the overload we rely on. `SqlExecutor` is intentionally narrower than
`pg.Client` (just `{ rows: unknown[] }`) so both the real client and the fake satisfy it
and apply logic stays DB-agnostic and unit-testable.

## Context

- Design spec §6 (two-phase flow) and §7 (graceful degradation): read-only refuses apply
  outright; `block` needs `force===true` **and** an approval token; `warn` needs a token;
  `info`/`ok` proceed. `apply_migration` consults the stored report, never the LLM.
- Core error codes to reuse: `READ_ONLY` (via `ReadOnlyError`), `BLOCKED_BY_SAFETY`,
  `APPROVAL_REQUIRED`, `PROPOSAL_MODIFIED`.
- Non-negotiables: TS strict, no `any`, zod at boundaries, never log/persist secrets
  (redact DB errors), graceful degradation with typed errors.
- Ledger is append-only *by convention*: new state is a status/applied_at/error update on
  the row for a proposal; the sql/checksum/report of a row are never rewritten.

## TDD Tasks (unit-by-unit, RED → GREEN)

1. **checksum** — determinism; whitespace-collapse + trailing-semicolon invariance;
   different SQL → different hash; hex sha256 shape. Then implement `computeChecksum`.
2. **gate** — truth table over verdict × force × token × readOnly:
   readOnly → `ReadOnlyError`; `block` w/o force → `BLOCKED_BY_SAFETY`; `block`+force w/o
   token → `APPROVAL_REQUIRED`; `block`+force+token → ok; `warn` w/o token →
   `APPROVAL_REQUIRED`; `warn`+token → ok; `info`/`ok` → ok. Then implement `gate`.
3. **ledger** — `ledgerDDL()` contains expected columns/table name; `LedgerRowSchema`
   round-trips; record helpers emit the expected INSERT text + param order. Then implement.
4. **apply** — with a recording fake `SqlExecutor`:
   - happy path: exact sequence BEGIN → `SET LOCAL lock_timeout` → `SET LOCAL
     statement_timeout` → each statement → INSERT applied row → COMMIT; returns applied row.
   - checksum mismatch → `PROPOSAL_MODIFIED`, **zero** queries issued.
   - gate refusal (block, no force) → error, zero queries.
   - statement error mid-apply → ROLLBACK + INSERT failed row (redacted error), rethrows
     typed error; asserts no secret leaks into persisted error.
   Then implement `applyMigration`.
5. **index** — smoke test that public API is exported.
6. **integration** (`test/integration.test.ts`) — testcontainers PG: `initLedger`, apply a
   small safe migration, assert it ran + ledger row persisted. `describe.skipIf` when Docker
   unavailable.

## Definition of done

`pnpm test` (units pass, integration skips), `pnpm typecheck`, `pnpm lint`, `pnpm build`
all green from `packages/pg-migrate/`. Conventional commits `feat(pg-migrate): …`.
