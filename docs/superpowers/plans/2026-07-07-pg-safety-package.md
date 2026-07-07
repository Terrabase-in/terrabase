# pg-safety Package Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:test-driven-development per unit. Steps use checkbox (`- [ ]`) syntax for tracking. Every rule predicate below was written against **real** libpg_query AST output, not from memory (see "Ground truth").

**Goal:** Build `@terrabase-v2/pg-safety`, the deterministic ~30-rule safety analyzer — the heart of terrabase-v2. It consumes `@terrabase-v2/pg-ast` (parse + typed node guards + walker) and `@terrabase-v2/core` (`Diagnostic`/`Severity`/`SafetyReport`/`summarize`/`atLeast`), runs a table-driven registry of pure `(ctx) => Diagnostic[]` rules against every statement of a migration, and returns a `SafetyReport` with a worst-severity verdict and a concrete safe-rewrite `suggestion` on every diagnostic.

**Architecture:**

- `src/context.ts` — `RuleContext`, `Rule`, and shared AST accessors (alter-table cmds, constraints of a ColumnDef, base type name, DDL detection).
- `src/rules/destructive.ts` — block-severity data-loss rules.
- `src/rules/locking.ts` — warn-severity lock-hazard rules.
- `src/rules/rewrite.ts` — warn-severity table-rewrite rules.
- `src/rules/compat.ts` — warn-severity client-breaking rename rules.
- `src/rules/backfill.ts` — warn-severity unbatched-DML rules.
- `src/rules/hygiene.ts` — info-severity best-practice/type-preference/migration-level rules.
- `src/registry.ts` — `RULES: Rule[]` aggregating every group.
- `src/analyze.ts` — `analyze(sql, opts?)` + `analyzeStatements(stmts, opts?)`: parse via `parseStatements`, compute per-statement `inTransaction`, run every rule against every statement, `summarize`.
- `src/index.ts` — public exports.

**Tech Stack:** TypeScript strict (ESM, `.js` relative imports), `@terrabase-v2/pg-ast`, `@terrabase-v2/core`, `vitest`. No zod imported directly (all validated types come from core). No `vitest.config` (default discovery).

**Ground truth** (captured by running `libpg-query@17.7.3` `parse()` in this worktree, 2026-07-07 — do not "correct" from memory):

- `DROP TABLE` → `{DropStmt:{removeType:'OBJECT_TABLE', behavior:'DROP_RESTRICT'|'DROP_CASCADE', missing_ok?:true}}`. `DROP SCHEMA` → `removeType:'OBJECT_SCHEMA'`. `DROP INDEX` → `removeType:'OBJECT_INDEX'`, `concurrent?:true`. **`DROP DATABASE` → `{DropdbStmt:{dbname}}`** (a distinct node, NOT DropStmt; no pg-ast guard — detect via `nodeTag`).
- `AlterTableStmt.cmds[].AlterTableCmd.subtype` observed: `AT_DropColumn`, `AT_DropNotNull`, `AT_SetNotNull`, `AT_DropConstraint`, `AT_AddConstraint`, `AT_AlterColumnType`, `AT_AddColumn`, `AT_SetLogged`, `AT_SetUnLogged` (capital L), `AT_SetAccessMethod`. Column-target cmds carry `name`; def-bearing cmds carry `def`.
- `AT_AddConstraint.def.Constraint.contype`: `CONSTR_UNIQUE`, `CONSTR_PRIMARY`, `CONSTR_FOREIGN`, `CONSTR_CHECK`. FK/CHECK: **without NOT VALID → `initially_valid:true`; with NOT VALID → `skip_validation:true`**. UNIQUE/PK inline build carries `keys`; the safe `ADD CONSTRAINT ... UNIQUE USING INDEX idx` carries **`indexname`** and no `keys` (must NOT be flagged).
- `AT_AlterColumnType.def.ColumnDef.typeName.names` (String svals, e.g. `pg_catalog`/`int8`).
- `AT_AddColumn.def.ColumnDef.constraints[].Constraint.contype`: `CONSTR_DEFAULT` (has `raw_expr`; a volatile default like `gen_random_uuid()` shows a nested `FuncCall`), `CONSTR_NOTNULL`, `CONSTR_GENERATED` (STORED), `CONSTR_IDENTITY`.
- `TruncateStmt.behavior` `DROP_RESTRICT`|`DROP_CASCADE`.
- `RenameStmt.renameType` `OBJECT_TABLE` vs `OBJECT_COLUMN`; `subname`/`newname`.
- `CreateStmt.tableElts[].ColumnDef.typeName.names`: `int4`(int/integer), `int2`(smallint), `int8`(bigint), `bpchar`(char), `varchar` (+`typmods` when bounded), `text`, `timestamp`, `timestamptz`, `serial`/`bigserial` (kept literal by the parser). `CreateStmt.if_not_exists?:true`; `IndexStmt.if_not_exists?:true`.
- `CreateTrigStmt` (add trigger). `VariableSetStmt.name` = `lock_timeout`/`statement_timeout`. `TransactionStmt.kind` `TRANS_STMT_BEGIN`/`TRANS_STMT_COMMIT`/`TRANS_STMT_ROLLBACK`.
- `UpdateStmt` without `whereClause` = unbatched; `InsertStmt.selectStmt.SelectStmt.fromClause` present = INSERT…SELECT backfill (VALUES has `valuesLists` instead).
- `CreateDomainStmt.constraints[]`; `AlterDomainStmt.subtype:'C'` = ADD CONSTRAINT. `DoStmt` body is an unparsed string (`args[].DefElem.arg.String.sval`) — dynamic-SQL heuristic runs over the statement source text.

**Context:** `packages/core` and `packages/pg-ast` are complete/committed and built (their `dist/` exists). Import from them; never re-implement. RuleContext is extended with `statements` (the whole migration) so the two migration-level rules (`require-timeout-settings`, `ban-uncommitted-transaction`) can inspect siblings — a deliberate, documented extension of the 5-field shape in the brief.

---

## Tasks (each: write failing test → red → implement → green → typecheck+lint → commit)

- [ ] **Task 1 — context + registry skeleton.** `src/context.ts` (`RuleContext`, `Rule`, AST accessors), empty-ish `src/registry.ts`, `src/analyze.ts` wiring `parseStatements`→per-statement `inTransaction`→run rules→`summarize`. Test: `analyze('SELECT 1;')` → `ok:true, verdict:'ok', statementCount:1`; multi-statement counting; `opts.pgVersion`/`inTransaction` threaded. Commit `feat(pg-safety): rule context + analyze engine`.
- [ ] **Task 2 — destructive rules** (`ban-drop-table`, `ban-drop-column`, `ban-drop-schema`, `ban-drop-database`, `ban-truncate`, `ban-drop-constraint`, `ban-drop-not-null`; all `block`). Test SAFE+UNSAFE fixtures asserting ruleId+severity+suggestion. Commit `feat(pg-safety): destructive block rules`.
- [ ] **Task 3 — locking rules** (`require-concurrent-index-creation`, `require-concurrent-index-deletion`, `ban-concurrent-index-creation-in-transaction`, `disallowed-unique-constraint`, `ban-add-primary-key`, `constraint-missing-not-valid`, `ban-add-trigger`; `warn`). Commit `feat(pg-safety): locking warn rules`.
- [ ] **Task 4 — rewrite rules** (`changing-column-type`, `adding-not-nullable-field`, `adding-field-with-default`, `adding-required-field`, `ban-add-stored-generated-column`, `ban-add-identity-column`, `ban-change-logged`, `ban-change-access-method`; `warn`). Commit `feat(pg-safety): table-rewrite warn rules`.
- [ ] **Task 5 — compat + backfill rules** (`renaming-table`, `renaming-column`, `ban-unbatched-update`, `ban-insert-select-backfill`; `warn`). Commit `feat(pg-safety): compat + backfill warn rules`.
- [ ] **Task 6 — hygiene rules** (`require-timeout-settings`, `prefer-robust-stmts`, `ban-uncommitted-transaction`, `prefer-bigint-over-int`, `prefer-identity`, `prefer-text-field`, `prefer-timestamptz`, `ban-char-field`, `ban-create-domain-with-constraint`, `ban-alter-domain-with-add-constraint`, `ban-dynamic-sql-injection`; `info`). Commit `feat(pg-safety): hygiene info rules`.
- [ ] **Task 7 — public API + integration test.** `src/index.ts` exports `analyze`, `analyzeStatements`, `RULES`, and the `Rule`/`RuleContext` types. Full multi-statement migration integration test. Then `pnpm test && pnpm typecheck && pnpm lint && pnpm build` all green. Commit `feat(pg-safety): wire up public exports`.
