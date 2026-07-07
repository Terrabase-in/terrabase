# terrabase-v2 — Design Spec

_Status: authoritative for this build. Derived from `build.md` (the component-sourcing report)._
_Date: 2026-07-07._

## 1. What it is

An **MCP server** that lets an AI agent perform **safe Postgres schema migrations**. A local
LLM (Ollama / `qwen2.5-coder`) may *draft* SQL from natural-language intent, but a
**deterministic rule engine over the real Postgres parser AST is the sole safety authority**.
Every write goes through a **two-phase, approval-gated flow** and lands in an **append-only
audit ledger**.

> Core principle: **the LLM proposes, the rules decide.** No migration is applied without a
> deterministic safety verdict and an explicit human/agent approval token.

## 2. Non-negotiables (inherited from terrabase v1)

- TypeScript **strict** everywhere; no `any` without a justified comment.
- **All external input validated with Zod at the boundary.**
- **No secrets in code, logs, errors, or responses.** DSNs are redacted before logging.
- In a **stdio MCP server, never write to stdout** except JSON-RPC (`console.error` only).
- Conventional commits; each unit ships with tests.

## 3. Architecture — pnpm monorepo (mirrors v1)

Dependency arrows point downward (a package depends on those below it).

```
apps/mcp-server        5 MCP tools + two-phase approval orchestration
  │
  ├── packages/pg-safety      the 30-rule deterministic analyzer  ← the heart
  │       └── packages/pg-ast   libpg_query (WASM) parse + traverse + typed guards
  ├── packages/pg-introspect  live schema → compact JSON model (pg-structure)
  ├── packages/pg-advisor     EXPLAIN(JSON) parse + HypoPG index advice
  ├── packages/pg-migrate     append-only audit ledger + transactional apply
  ├── packages/llm            Ollama structured output + retry-on-zod-error
  └── packages/core           shared types, zod, errors, config, DSN redaction
```

Package names are scoped `@terrabase-v2/<name>`. Each is a small, independently testable
unit built with `tsup` (ESM). Turbo orchestrates build/typecheck/lint/test.

### Package responsibilities

| Package | Does | Depends on |
|---|---|---|
| `core` | `Diagnostic`/`Severity` types, shared zod schemas, typed errors, env config loader, DSN parse+redact, pg-version helpers | — |
| `pg-ast` | Parse SQL→AST via `libpg-query`; split into per-statement nodes; lightweight walker; typed node guards (`AlterTableStmt`, `IndexStmt`, `DropStmt`, `RenameStmt`, `CreateStmt`, …) | core |
| `pg-safety` | Table-driven registry of rules; each rule is a pure `(ctx) => Diagnostic[]`; aggregates into a `SafetyReport` with a worst-severity verdict + safe-rewrite suggestions | core, pg-ast |
| `pg-introspect` | `pg-structure` → compact schema model (tables, columns, indexes, FKs, row estimates) for tool output + LLM context | core, pg |
| `pg-advisor` | Parse `EXPLAIN (FORMAT JSON)` into a plan tree + heuristics; extract candidate columns from AST; simulate indexes via HypoPG with Tier-1 catalog fallback | core, pg-ast, pg |
| `pg-migrate` | Ledger DDL + append-only rows (proposal, report JSON, approval token, checksum, applied_at); transactional apply with lock/statement timeouts | core, pg |
| `llm` | Ollama client; zod→JSON-schema (`z.toJSONSchema`); `temperature:0`; retry loop feeding zod errors back; hard-fails closed when unreachable | core |
| `mcp-server` | `McpServer` over stdio; 5 tools with zod I/O + structured content; orchestrates the two-phase flow | all above |

## 4. The five MCP tools

1. **`inspect_schema`** — returns the compact schema model (optionally filtered to
   schemas/tables). Read-only.
2. **`propose_migration`** — input: natural-language `intent` **or** raw `sql`, plus optional
   target tables. If `intent`, the LLM drafts SQL (advisory). Then the **rule engine analyzes
   every statement** and returns a `SafetyReport` + a signed **`proposalId`**. **Nothing is
   applied.**
3. **`apply_migration`** — input: `proposalId` + `approvalToken`. Refuses unless the proposal
   exists, is unmodified (checksum match), and its worst severity is either below the blocking
   threshold or has been explicitly force-approved. Applies inside one transaction with
   `lock_timeout`/`statement_timeout`, then records the outcome in the ledger.
4. **`explain_query`** — runs `EXPLAIN (FORMAT JSON[, ANALYZE])`, returns the parsed plan tree
   + flagged problems (seq scans on large tables, bad row estimates, expensive sorts).
5. **`advise_index`** — for a query or workload, extracts candidate columns, simulates indexes
   with HypoPG, returns recommendations that actually lower planner cost. Degrades to Tier-1
   catalog checks (missing FK indexes, unused/duplicate indexes) when HypoPG is absent.

## 5. Safety rule engine (the heart)

- A `Rule` is `{ id, title, severity, appliesTo, check(ctx) => Diagnostic[] }`.
- `RuleContext = { stmt, statementIndex, sql, pgVersion, inTransaction }`.
- `Severity`: `block | warn | info`. Destructive/data-loss default to `block`; locking &
  rewrite hazards to `warn`; hygiene to `info`. Severity is configurable per rule.
- Each `Diagnostic` carries a human message **and** a concrete safe-rewrite suggestion.
- The full ~30-rule set from `build.md` §4(c) is implemented (destructive, locking, rewrite,
  backward-incompat, backfill, hygiene). Rules are pure and unit-tested with SQL fixtures.
- The engine is the authority: `apply_migration` consults the stored report, never the LLM.

## 6. Two-phase approval flow

```
propose_migration(intent|sql)
  → [llm draft if intent]  → parse → analyze → SafetyReport
  → persist proposal (sql, report, checksum) → return {proposalId, report}
                                   │
                        (agent/human reviews report)
                                   │
apply_migration(proposalId, approvalToken[, force])
  → verify proposal + checksum + gate on verdict
  → BEGIN; SET lock_timeout/statement_timeout; run statements; COMMIT
  → append ledger row (applied_at, status)   |  on error: ROLLBACK + record failure
```

`block`-severity diagnostics require `force:true` **and** a matching approval token; `warn`
requires the token; `info` is informational. Read-only mode refuses `apply_migration` outright.

## 7. Graceful degradation (this environment has no Docker / no Ollama)

- **No Ollama** → `propose_migration` with `intent` returns a clear, typed error telling the
  caller to supply `sql` directly or start Ollama. Passing `sql` always works. The analyzer
  never needs the LLM.
- **No live DB** → `inspect_schema`/`explain_query`/`advise_index`/`apply_migration` return a
  typed "no connection" error; `propose_migration` still parses + analyzes SQL offline using
  `TERRABASE_PG_VERSION`.
- **No HypoPG** → advisor falls back to catalog Tier-1 checks.
- **No Docker** → integration tests using `@testcontainers/postgresql` skip automatically;
  unit tests (parser + full rule engine) run everywhere and are the coverage backbone.

## 8. Testing

- **Unit (run everywhere):** parser wrapper, every rule against fixtures, EXPLAIN-JSON parser,
  candidate extraction, DSN redaction, zod schema round-trips, ledger checksum logic.
- **Integration (skip without Docker):** apply a migration to a real PG via testcontainers and
  assert the analyzer's verdicts against real lock behavior; ledger persistence; HypoPG sim.
- **Live (skip without Ollama):** structured-output round-trip.

## 9. Explicitly out of scope (Stage 2+)

Multi-engine adapters (MySQL/SQLite), a web UI, `pg_stat_statements` workload mining, and the
"optimization by LLM" advisor loop. Interfaces are kept engine-neutral where cheap so Postgres
is cleanly the first adapter.
