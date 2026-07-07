# pg-advisor Package Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:test-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `@terrabase-v2/pg-advisor`, the package behind the MCP `explain_query` and
`advise_index` tools. It (1) parses `EXPLAIN (FORMAT JSON)` output into a typed plan tree and
flags plan problems, (2) extracts candidate index columns from a query's AST, and (3) advises
indexes — Tier-2 via HypoPG hypothetical-index simulation when the extension is present, Tier-1
via catalog heuristics (missing FK indexes, unused/duplicate indexes) when it is not.

**Architecture:** Four small, independently testable units plus a barrel:

- `src/explain.ts` — `parseExplain(input: unknown): PlanTree` + a **lenient** recursive zod
  schema (`PlanNodeSchema` via `z.looseObject` + `z.lazy`) that validates the canonical
  `EXPLAIN (FORMAT JSON)` shape while tolerating the dozens of extra keys real plans carry.
- `src/plan-heuristics.ts` — `analyzePlan(tree, opts?): PlanProblem[]`; pure heuristics over the
  plan tree (seq scan on a big relation, large row mis-estimate, on-disk/expensive sort, costly
  nested loop).
- `src/candidates.ts` — `extractCandidates(sql): Promise<Candidate[]>`; parses via `pg-ast` and
  collects `ColumnRef`s from WHERE / JOIN-ON / GROUP BY / ORDER BY (never the target list),
  de-duplicated.
- `src/advise.ts` — `adviseIndex(runner, sql, opts?): Promise<Recommendation[]>` over an
  **injectable** `QueryRunner` so every path is unit-testable with a fake runner (no network).
  Tier-2 HypoPG simulation with graceful Tier-1 catalog fallback; `NoDatabaseError` with no runner.
- `src/index.ts` — public barrel.

**Tech Stack:** TypeScript (strict), `zod@4` (`z.looseObject`, `z.lazy`), `@terrabase-v2/pg-ast`
(`parseStatements`, `findAll`), `@terrabase-v2/core` (`NoDatabaseError`, `TerrabaseError`,
`Diagnostic`), `pg` (types only, via injected runner), `@testcontainers/postgresql` (integration
test, auto-skips), `vitest`.

**Ground truth used while writing this plan** (captured by actually running the installed
`libpg-query@17.7.3` through `@terrabase-v2/pg-ast` in this worktree, and by checking the
`zod@4.4.3` API — do not "correct" these from memory):

- `parseStatements('SELECT * FROM t1 JOIN t2 ON t1.x = t2.y WHERE t1.a = 1 AND t1.b > 2 GROUP BY t1.d ORDER BY t1.c')`
  yields a `{ SelectStmt: {...} }` whose payload keys are
  `targetList, fromClause, whereClause, groupClause, sortClause, limitOption, op`.
  - A qualified `ColumnRef` serialises as `{ fields: [{String:{sval:'t1'}},{String:{sval:'a'}}], location }`;
    an unqualified one has a single `String` field; `SELECT *` is `{ fields: [{A_Star:{}}] }`.
  - `whereClause` → `{ BoolExpr: { args: [{A_Expr:{lexpr:ColumnRef, rexpr:A_Const}}, ...] } }`.
  - `fromClause` → `[{ JoinExpr: { larg: RangeVar, rarg: RangeVar, quals: {A_Expr:{lexpr,rexpr:ColumnRef}} } }]`
    (RangeVars are the tables, `quals` holds the join columns; `findAll(fromClause,'ColumnRef')`
    returns only the join columns, never the table RangeVars).
  - `groupClause` → `[{ ColumnRef }]` directly; `sortClause` → `[{ SortBy: { node: ColumnRef } }]`.
  - **SQL clause order matters**: `GROUP BY` must precede `ORDER BY` or libpg_query throws a
    syntax error (the design brief's example query had them reversed).
- `EXPLAIN (FORMAT JSON)` canonical shape (Postgres docs / build.md §6): a **one-element array**
  `[{ "Plan": PlanNode, "Planning Time"?, "Execution Time"? }]`; each `PlanNode` has
  `"Node Type": string, "Total Cost": number, "Plan Rows": number`, optional
  `"Startup Cost", "Actual Rows", "Actual Total Time", "Relation Name", "Sort Method",
  "Sort Space Type", "Sort Space Used", "Index Name"`, and optional child `"Plans": PlanNode[]`,
  plus many other keys → schema must be lenient.
- `zod@4.4.3` exposes `z.looseObject({...})` (keeps unknown keys — verified) and `z.lazy(...)`
  for the recursive `Plans` array. `.passthrough()` is the v3 spelling; use `looseObject` in v4.

---

## Context for the implementer

- Package 5 of the terrabase-v2 build. `packages/core` and `packages/pg-ast` are COMPLETE and
  committed; depend on both via `workspace:*` and import — never re-implement — their exports
  (`NoDatabaseError`, `TerrabaseError`, `Diagnostic`, `summarize`, `redactDsn` from core;
  `parseStatements`, `walk`, `findAll`, node guards from pg-ast).
- Scaffolding files (`package.json`, `tsconfig.json`, `tsup.config.ts`) mirror the sibling
  packages exactly and are already created. Build `core` and `pg-ast` once
  (`pnpm --filter @terrabase-v2/core build && pnpm --filter @terrabase-v2/pg-ast build`) so the
  workspace `dist/` resolves for imports.
- Root conventions: strict TS (`noUncheckedIndexedAccess`, `verbatimModuleSyntax` → `import type`,
  `exactOptionalPropertyTypes` → build optional-keyed objects conditionally, never `key: undefined`),
  ESM with `.js` import suffixes, tests in `test/*.test.ts` (vitest default discovery, no config
  file), terse style, no `any`, validate external input (DB rows) with zod.
- **Environment: NO Docker / NO live Postgres.** Units must pass fully offline and are the
  definition of done. The one testcontainers integration test must auto-skip cleanly.

---

### Task 1: EXPLAIN JSON parser (`src/explain.ts`)

Lenient recursive zod schema; `parseExplain(input: unknown): PlanTree` accepting the array form
`[{Plan}]`, a bare `{Plan}`, or a bare plan node; throws `TerrabaseError('VALIDATION_ERROR')` on
malformed input. Unit-test: parses a realistic nested fixture; unwraps all three input shapes;
keeps unknown keys; throws on non-object / missing Node Type / wrong-typed cost.

### Task 2: Plan heuristics (`src/plan-heuristics.ts`)

`PlanProblem = { nodeType, relation?, message, suggestion }`. `analyzePlan(tree, opts?)` walks
the tree (root + nested `Plans[]`) and flags: Seq Scan with `Plan Rows >= seqScanRowThreshold`
(default 10000); row mis-estimate when `Actual Rows` present and
`max(planned,actual)/max(1,min) >= misestimateRatio` (default 10); Sort with
`Sort Space Type === 'Disk'` or a `Sort Method` mentioning disk/external; Nested Loop with
`Total Cost >= nestedLoopCostThreshold` (default 100000). Unit-test each on a crafted fixture and
assert a clean plan yields `[]`.

### Task 3: Candidate extraction (`src/candidates.ts`)

`Candidate = { table?: string; column: string }`. `extractCandidates(sql)` parses all statements;
for each, reads `whereClause`/`fromClause`/`groupClause`/`sortClause` off the statement payload and
`findAll(clause,'ColumnRef')`; maps each `ColumnRef.fields` to `{table?, column}` (last `String` =
column, prior `String` = table; skip any ref containing `A_Star`); de-dupes by `table|column`.
Unit-test on the real ground-truth query for WHERE/JOIN/GROUP BY/ORDER BY coverage and de-dup.

### Task 4: Index advisor (`src/advise.ts`)

`QueryRunner = (text, params?) => Promise<{ rows: unknown[] }>`. `Recommendation` carries
`kind, table, columns, ddl, rationale, tier, estimatedCostBefore?, estimatedCostAfter?`.
`adviseIndex(runner, sql, opts?)`: no runner → `NoDatabaseError`. Detect HypoPG via `pg_extension`;
present → Tier-2 (baseline `EXPLAIN (FORMAT JSON)`, then per candidate: `hypopg_reset`,
`hypopg_create_index('CREATE INDEX ...')`, re-EXPLAIN; keep those that add an index-scan node and
cut root Total Cost by `>= minImprovement`, ranked by improvement). Absent/`forceTier1` → Tier-1
catalog checks (missing FK indexes, unused indexes, duplicate indexes), ranked by fixed priority.
All DB rows validated with zod. Unit-test every branch with an injected fake runner that dispatches
on query text; assert `NoDatabaseError` with no runner and graceful Tier-2→Tier-1 degradation.

### Task 5: Barrel (`src/index.ts`) + integration test

Re-export the public API. One `@testcontainers/postgresql` integration test that auto-skips when
Docker is unavailable: spins Postgres, creates a schema, tries `CREATE EXTENSION hypopg`, runs
`adviseIndex`, asserts a sensible recommendation (Tier-2 if hypopg installed, else Tier-1).

---

## Self-review notes

- Every AST shape above was captured from the installed parser, not inferred from `.d.ts`.
- `parseExplain` tolerates both a pre-parsed JS object (node-pg parses the `json` column) and a
  raw JSON string (it `JSON.parse`s strings) so it works against real `EXPLAIN` rows.
- Tier-2 interpolates the user's own SQL into `EXPLAIN` (arbitrary query bodies can't be
  parameterised); catalog Tier-1 queries take no user input. No DSNs are logged anywhere.
- Scope boundary: this plan covers `packages/pg-advisor` only.
