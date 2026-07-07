# terrabase-v2: Open-Source Component Sourcing Report

## TL;DR
- **The safety analyzer's foundation exists and is permissive: use `libpg-query` (WASM build of Postgres's own C parser, MIT) as the SQL/DDL AST engine, and re-implement the *rule logic* from squawk (now Apache-2.0 OR MIT), strong_migrations (MIT), and Atlas (Apache-2.0) — port the rules, don't port the tools.** The consolidated ~30-rule unsafe-operation list is provided below.
- **~70% of terrabase-v2 can lean on battle-tested, permissively-licensed npm packages** (`@modelcontextprotocol/sdk`, `pg`, `pg-structure`/`pg-introspection`, `libpg-query`, `node-pg-migrate`, `ollama`, `zod`, `@testcontainers/postgresql`). The parts you MUST build yourself are the approval-gating orchestration, the MCP tool glue, and the deterministic rule engine that consumes the AST.
- **Watch the licenses**: the Ruby/Go reference tools (strong_migrations MIT, squawk Apache/MIT, Atlas Apache-2.0 core but default binary under a proprietary EULA, Dexter MIT, crystaldba/postgres-mcp MIT, pev2 PostgreSQL license) are all reusable, but `pglast` (Python) is GPL-3.0 — avoid it as a dependency; and Atlas's most valuable Postgres concurrency checks (PG101–PG311) are gated behind the proprietary Atlas Pro tier, so use them only as a rule *reference*.

## Key Findings

1. **MCP scaffolding**: Use the official `@modelcontextprotocol/sdk` (TypeScript, MIT) with `McpServer` + `registerTool` + `StdioServerTransport`. Study **Bytebase DBHub** (MIT, TypeScript, 3k stars / 258 forks) as the cleanest reusable reference for a Postgres MCP server, and **crystaldba/postgres-mcp** (MIT, Python) for tool design around EXPLAIN/index tuning.
2. **Schema introspection**: `pg-structure` (MIT) gives the richest ready-made object model; `pg-introspection` (Graphile, MIT) is the leaner, strongly-typed catalog reader. Use `pg` (node-postgres, MIT) as the driver.
3. **SQL AST (the heart)**: `libpg-query` / `pgsql-parser` (MIT wrappers over Postgres's own C parser, WASM) is the only choice with 100% Postgres-DDL fidelity. `pgsql-ast-parser` (pure TS, permissive) and `node-sql-parser` (license needs verification) are fallbacks but incomplete for DDL.
4. **Migration safety rules**: squawk (32 rules), strong_migrations, and Atlas together define the canonical unsafe-operation set. Port the logic into your own TS rule engine on top of the libpg_query AST.
5. **Migration execution/ledger**: `node-pg-migrate` (MIT) has a programmatic `runner()` API and its own ledger table; `Umzug` (MIT) is the framework-agnostic runner if you want to own the SQL.
6. **EXPLAIN parsing/visualization**: `pev2` (dalibo, PostgreSQL license) contains reusable plan-parsing logic; for headless use, run `EXPLAIN (FORMAT JSON)` and parse the JSON directly.
7. **Index advising**: Use **HypoPG** (Postgres extension) for hypothetical-index cost simulation, mirror **Dexter**'s (MIT) algorithm, and study **crystaldba/postgres-mcp** (MIT) which combines pglast candidate-extraction + HypoPG.
8. **Ollama structured output**: `ollama` (official ollama-js, MIT) with the `format` parameter fed a Zod→JSON-schema, validated with `zod`. Use `qwen2.5-coder` (Apache-2.0) tags.
9. **Supporting**: `@testcontainers/postgresql` (MIT) for real-Postgres integration tests; `pg-connection-string` for DSN parsing; gitleaks for CI secret scanning; `zod` everywhere for validation.

## Details

### Area 1 — MCP Server Scaffolding & Existing Database MCP Servers

**PRIMARY: `@modelcontextprotocol/sdk`** (official TypeScript SDK)
- Link: github.com/modelcontextprotocol/typescript-sdk; npm `@modelcontextprotocol/sdk`. License: **MIT**. Language: TypeScript. Runs on Node, Bun, Deno.
- Node/TS: native. Requires `zod` as a peer dependency (imports `zod/v4`, backward-compatible with Zod 3.25+).
- API: `new McpServer({name, version})` → `server.registerTool(name, {title, description, inputSchema, outputSchema}, handler)` → `await server.connect(new StdioServerTransport())`. Structured returns via `outputSchema` + `structuredContent`. Errors: return `{isError:true}` for tool errors, throw `McpError` for protocol errors.
- Note on versioning: the repo is moving toward a "v2" (2026-07-28 spec); v1.x remains the supported production release with 6+ months of fixes after v2 ships. Pin your version. There is a stdio caveat: **never `console.log` in a stdio server** — stdout is reserved for JSON-RPC; use `console.error`.
- Reuse verdict: This is the backbone. Use `registerTool` for each terrabase tool (inspect_schema, propose_migration, apply_migration, explain_query, advise_index) with Zod input/output schemas.

**PRIMARY REFERENCE TO STUDY: Bytebase DBHub** (`bytebase/dbhub`)
- Link: github.com/bytebase/dbhub; npm `@bytebase/dbhub`. License: **MIT**. Language: TypeScript. The GitHub repo header shows **3k stars and 258 forks**; PulseMCP lists it as released Mar 14, 2025. Actively maintained (commits June 2026). Built with `tsup`, uses pnpm.
- What it exposes: it is deliberately minimal ("token-efficient, just two MCP tools"): `execute_sql` (with transaction support and read-only/row-limit/timeout guardrails) and `search_objects` (progressive schema/table/column/index/procedure discovery). Multi-DB (Postgres, MySQL, MariaDB, SQL Server, SQLite) via an adapter pattern. Read-only mode via `--readonly`. Requires Node ≥ 22.5.0 (uses built-in `node:sqlite`).
- Reuse verdict: Best clean-code reference for tool registration, the multi-engine adapter port (which matches terrabase's Stage-2 plan), DSN handling, and read-only guardrails. Study, borrow patterns; MIT license permits direct code reuse.

**Reference: `@modelcontextprotocol/server-postgres`** (Anthropic reference server)
- Link: via modelcontextprotocol/servers. License: MIT. TypeScript. ~12.8k stars on the umbrella repo; "Updated Jan 2025" and now in the archived/reference set. Tools: `query` (read-only), `list_schemas`, `list_tables`, `describe_table`. Read-only only.
- Reuse verdict: Good minimal template for read-only schema tools, but it is a reference/archived server — do not depend on it; copy the introspection SQL patterns.

**Reference: Supabase MCP** (`supabase-community/supabase-mcp`)
- Link: github.com/supabase-community/supabase-mcp; npm `@supabase/mcp-server-supabase`. License: Apache-2.0. TypeScript. Actively maintained.
- Relevant tools: `execute_sql`, `apply_migration` (DDL is tracked as a migration — directly analogous to terrabase's two-phase write), `list_tables`, `list_extensions`, `list_migrations`, `generate_typescript_types`, `get_advisors` (security/perf lints). Read-only mode via `--read-only` flag (runs as read-only PG user; note it only applies to `execute_sql`/`apply_migration`). It exports `createToolSchemas()` for Vercel AI SDK interop. Note: it depends transitively on `libpg-query` (may need `--ignore-scripts` on recent macOS).
- Reuse verdict: The `apply_migration` vs `execute_sql` split and `get_advisors` are the closest existing analog to terrabase's approval-gated writes + safety analysis — study its ergonomics.

### Area 2 — Postgres Connectivity & Schema Introspection

**Driver — PRIMARY: `pg` (node-postgres)** — MIT, the de-facto standard, huge ecosystem, `Pool`/`Client`, parameterized queries. Use this as the connection layer. Runner-up `postgres` (porsager, Unlicense/MIT) is faster and has nicer tagged-template ergonomics but a smaller ecosystem; `pg-promise` (MIT) adds transaction/task helpers on top of `pg`.

**Introspection — PRIMARY: `pg-structure`** (`ozum/pg-structure`)
- npm `pg-structure`. License: **MIT**. Language: TypeScript. Reverse-engineers a live DB into a detailed JS object graph: `Db → Schema → Table → Column → ForeignKey → Relation → Index → Type`. One call (`pgStructure(...)`) returns the whole model with typed accessors and relationship navigation.
- Reuse verdict: Best "cleanest structured schema model out of the box." Use it for the inspect-schema tool and to build the context you feed Qwen. It does the pg_catalog/information_schema querying for you.

**Introspection — RUNNER-UP: `pg-introspection`** (Graphile)
- npm `pg-introspection`. License: **MIT** (Graphile; sponsorship-encouraged but MIT-licensed). Strongly-typed, catalog-faithful: `makeIntrospectionQuery()` → run via `pg` → `parseIntrospectionResults()` gives typed access to `pg_class`, `pg_attribute`, etc., with TS docs pulled from Postgres's own catalog docs.
- Reuse verdict: Choose this over pg-structure if you want a single introspection SQL round-trip and raw-catalog fidelity (better for deterministic diffing); pg-structure if you want a richer ready-made object model. Both are MIT.

Others: `@databases` (MIT), `kysely-codegen`/`drizzle-kit introspect` (MIT) — these are ORM-codegen oriented; overkill unless you also adopt the ORM. Prisma's introspection engine is not cleanly usable standalone. Plain `information_schema`/`pg_catalog` queries remain the fallback and are what all these libraries wrap.

### Area 3 — SQL Parsing / AST (DEEP FOCUS — the deterministic safety analyzer core)

This is the technical heart. The decision is clear: **use the real Postgres C parser compiled to WASM.**

**PRIMARY: `libpg-query` (+ `pgsql-parser`)**
- Links: npm `libpg-query` (launchql/constructive-io `libpg-query-node`), npm `pgsql-parser`. License: **MIT** (the wrapper); the underlying `pganalyze/libpg_query` is **3-clause BSD** + PostgreSQL License (both permissive). Language: C→WASM with TypeScript bindings.
- Node/TS: **WASM** — no native compilation, cross-platform (Linux/macOS/Windows), Node + browser. `libpg-query` exposes `parseQuery`/`parseQuerySync` (async recommended; sync needs `await loadModule()` first), plus `fingerprint`, `scan`, and `parsePlPgSQL`. `pgsql-parser` adds symmetric **deparse** (AST→SQL) and is "validated against 23,000+ SQL statements." `pgsql-deparser` is a pure-TS, zero-WASM deparser if you only need AST→SQL.
- Multi-version: `@pgsql/parser` supports PG 13–17 with runtime version selection; `@libpg-query/parser` targets PG 18. Build with the `17-latest` branch by default. Companion: `@pgsql/types`, `@pgsql/enums`, `@pgsql/utils`, `@pgsql/traverse` (Babel-style visitor pattern over the AST).
- Accuracy: 100% — it *is* Postgres's grammar, so it handles all Postgres DDL (ALTER TABLE variants, CONCURRENTLY, partitions, domains, generated columns, etc.) exactly as the server would.
- Reuse verdict: **This is the parser for the safety analyzer.** Parse each proposed migration statement to the libpg_query AST, then run your rule engine over the typed nodes (`AlterTableStmt`, `IndexStmt`, `DropStmt`, `RenameStmt`, etc.). Use `@pgsql/traverse` for walking. The WASM build removes the native-binary pain that afflicts squawk.

**RUNNER-UP (pure TS, no WASM): `pgsql-ast-parser`** (`oguimbal/pgsql-ast-parser`)
- npm `pgsql-ast-parser`. License: **permissive (MIT/BSD-style)**. Pure TypeScript, zero runtime deps, built to power the `pg-mem` in-memory Postgres emulator. Provides `parse`, `parseFirst`, `astVisitor`, `astMapper`, `toSql`, location tracking, comment retention.
- Limitation: it is a hand-written, *partial* Postgres grammar ("yet another simple Postgres SQL parser") — it does not cover every DDL construct libpg_query does, and can lag Postgres features.
- Reuse verdict: Use only if you need a dependency-free, synchronous, browser-friendly parser and can tolerate incomplete DDL coverage. For a safety analyzer where a missed DROP is a catastrophe, libpg_query's completeness wins. Keep pgsql-ast-parser as an optional fast-path/fallback.

**Other options considered:**
- `node-sql-parser` (`taozhi8833998/node-sql-parser`): multi-dialect (incl. Postgresql), `astify`/`sqlify`, `tableList`/`columnList` extraction, location tracking. License: **verify carefully** — it has carried commercial-use notices historically. Multi-dialect grammar is hand-maintained and less faithful to Postgres DDL than libpg_query. Not recommended as the primary for a Postgres-first safety tool.
- `sql-parser-cst`: produces a **CST** (preserves whitespace/comments for exact round-trip); Postgres support is *experimental* (v16). Excellent for formatters, not for DDL safety analysis yet.
- `@pg-nano/pg-parser`: native (prebuilt binary via prebuild-install) libpg_query binding, 100% typed AST, no deparse. A native alternative to the WASM `libpg-query` if you want native speed and accept prebuilt-binary distribution.

### Area 4 — Migration Safety / Linting Rules (DEEP FOCUS)

**(a) OSS tools that exist:**
- **squawk** (`sbdchd/squawk`) — Rust Postgres migration linter. License: **`Apache-2.0 OR MIT`** (confirmed current in master `Cargo.toml`; current version is **v2.59.0**, confirmed via squawk's official pre-commit config `rev: v2.59.0`; it was historically GPL-3.0 but has been relicensed to permissive). **32 rules** (full canonical list synthesized below; for scale, a 2026 DEV Community comparison notes squawk has "~1,000 GitHub stars and ~600,000 downloads per month"). Distributes via npm (`squawk-cli`), PyPI, Docker, prebuilt binaries; has a WASM playground and an LSP/VSCode extension. Its own parser is now a CST based on rust-analyzer's parser (it moved off native libpg_query).
- **strong_migrations** (`ankane/strong_migrations`) — Ruby gem, the canonical human-readable catalog of unsafe operations + safe rewrites. License: **MIT**. Battle-tested at Instacart. Supports Postgres/MySQL/MariaDB.
- **Atlas** (`ariga/atlas`) — Go. Source license **Apache-2.0**, but the *default distributed binary* is under a proprietary Atlas EULA (a separate Apache-2.0 "community" binary exists), and **`atlas migrate lint` is no longer in the free Starter plan as of v0.38** — many of its best Postgres checks are **Atlas Pro** only. Its `sql/sqlcheck` analyzers are the most systematically coded rule set (codes below).
- Also: `doctolib/safe-pg-migrations` (Ruby, actively encodes lock/statement-timeout rewrites), `fatkodima/online_migrations` (Ruby), and the Django-side linters (django-migration-linter, django-pg-zero-downtime-migrations).

**(b) Can any be shelled out / bound from Node?**
- squawk: yes — `squawk-cli` is on npm and supports `--reporter json` and stdin, so you *could* shell out. But it historically only ran on Linux/macOS (native libpg_query dependency — per squawk's docs.rs page: "due to squawk's dependency on libpg_query, squawk only supports Linux and macOS"; a newer squawk FAQ now claims Windows support via npm/pip/Docker, so verify at integration time), and it adds a Rust binary to your supply chain. **Recommendation: do NOT shell out; port the rules.** The rules are simple AST predicates and you already have the superior WASM parser.
- Atlas: shelling out is undesirable due to the EULA/Pro gating on lint. Use its rule codes as a *specification*, not a runtime dependency.
- strong_migrations: Ruby, no Node binding — port the list (it's documentation, not code you'd call).
- **Verdict: port-the-logic-only for all three.** The deliverable is your own TS rule engine over the libpg_query AST.

**(c) CONSOLIDATED UNSAFE-OPERATION RULE LIST** (synthesized from squawk + strong_migrations + Atlas — implement each as an AST predicate; each yields a severity + a safe-rewrite suggestion):

*Destructive / data-loss (block by default, require explicit confirmation):*
1. **DROP TABLE** (squawk `ban-drop-table`; Atlas `DS102`) — irreversible data loss.
2. **DROP COLUMN** (squawk `ban-drop-column`; Atlas `DS103`) — data loss; also breaks cached app schemas. Safe path: stop referencing, then drop later.
3. **DROP SCHEMA** (Atlas `DS101`).
4. **DROP DATABASE** (squawk `ban-drop-database`).
5. **TRUNCATE**, and especially **TRUNCATE ... CASCADE** (squawk `ban-truncate-cascade`) — data loss, cascades to FK-referencing tables.
6. **DROP of a constraint**: foreign key (Atlas `CD101`), check (`CD102`), primary key (`CD103`).
7. **DROP NOT NULL** (squawk `ban-drop-not-null`) — may break clients expecting non-null.

*Locking / blocking DDL (warn; require CONCURRENTLY or timeouts):*
8. **CREATE INDEX without CONCURRENTLY** (squawk `require-concurrent-index-creation`; Atlas `PG101`) — takes a lock that blocks writes.
9. **DROP INDEX without CONCURRENTLY** (squawk `require-concurrent-index-deletion`; Atlas `PG102`) — ACCESS EXCLUSIVE lock blocks reads+writes.
10. **CREATE INDEX CONCURRENTLY inside a transaction** (squawk `ban-concurrent-index-creation-in-transaction`; Atlas `PG103` — needs `txmode none`) — not allowed in a txn.
11. **ADD UNIQUE constraint directly** (squawk `disallowed-unique-constraint`; Atlas `PG105`) — ACCESS EXCLUSIVE lock while the backing index builds. Safe path: `CREATE UNIQUE INDEX CONCURRENTLY` then `ADD CONSTRAINT ... USING INDEX`.
12. **ADD PRIMARY KEY** directly (Atlas `PG104`) — ACCESS EXCLUSIVE lock; implicitly sets NOT NULL requiring a scan (`PG304`).
13. **ADD FOREIGN KEY / CHECK constraint without NOT VALID** (squawk `constraint-missing-not-valid`, `adding-foreign-key-constraint`; Atlas `PG305`/`PG306`) — full table scan + blocks writes. Safe path: add `NOT VALID`, then `VALIDATE CONSTRAINT` (SHARE UPDATE EXCLUSIVE lock).
14. **ADD trigger to existing table** (Atlas `PG308`) — SHARE ROW EXCLUSIVE lock blocks writes.

*Table-rewrite / full-scan operations (warn; suggest batched/multi-step):*
15. **Changing a column type** (squawk `changing-column-type`; Atlas `PG301`) — table + index rewrite under ACCESS EXCLUSIVE; also breaks running clients.
16. **SET NOT NULL on existing column** (squawk `adding-not-nullable-field`; Atlas `MF104`/`PG303`) — full table scan; blocks reads+writes. Safe path: add `CHECK (col IS NOT NULL) NOT VALID`, backfill, validate, then set NOT NULL (PG12+ skips the scan).
17. **ADD COLUMN with volatile DEFAULT** (squawk `adding-field-with-default`; Atlas `PG302`) — table rewrite on PG < 11 (PG 11+ is safe for non-volatile defaults).
18. **ADD non-nullable column** / required field (squawk `adding-not-nullable-field`, `adding-required-field`; Atlas `MF103`, MySQL `MY101`) — may fail / rewrite. Safe path: add nullable, set default, backfill in batches, then add constraint.
19. **ADD STORED generated column** (Atlas `PG309`), **ADD identity column** (`PG310`), **change access method** (`PG311`), **change LOGGED/UNLOGGED** (`PG307`) — full rewrites.
20. **ADD UNIQUE INDEX to existing column** / **make index unique** (Atlas `MF101`/`MF102`) — may fail on existing duplicate values.

*Backward-incompatibility / client-breaking (warn):*
21. **RENAME TABLE** (squawk `renaming-table`; Atlas `BC101`) — breaks running clients. Safe path: create view/alias, migrate reads, then rename.
22. **RENAME COLUMN** (squawk `renaming-column`; Atlas `BC102`) — same.

*Backfill hazards (the analyzer must specifically flag unbatched data DML):*
23. **Unbatched UPDATE/backfill** on a large table within a migration — long-running write lock / bloat. (strong_migrations/safe-pg-migrations guidance; Atlas `data_depend` family.) Flag any `UPDATE`/`INSERT ... SELECT` without a batching/limit construct in a migration context.

*Hygiene / best-practice (info-level, configurable):*
24. **Missing lock_timeout / statement_timeout** (squawk `require-timeout-settings`; Atlas transaction analyzers) — always set short timeouts for migrations.
25. **Non-robust statements** — missing `IF NOT EXISTS`/`IF EXISTS` (squawk `prefer-robust-stmts`).
26. **Uncommitted / nested transactions** (squawk `ban-uncommitted-transaction`, `transaction-nesting`; Atlas `TX101`/`TX201`).
27. **Type-preference lints**: `prefer-bigint-over-int`/`-smallint`, `prefer-identity` (over serial), `prefer-text-field` (over varchar(n), whose length change needs ACCESS EXCLUSIVE), `prefer-timestamptz`, `ban-char-field` (squawk).
28. **Domain constraints**: `ban-create-domain-with-constraint`, `ban-alter-domain-with-add-constraint` (squawk).
29. **Non-linear / out-of-order migrations** (Atlas `non_linear`) and identifier length / enum ordering / table-schema qualification (squawk `identifier-too-long`, `require-enum-value-ordering`, `require-table-schema`).
30. **Possible SQL injection via dynamic SQL** (Atlas `SA101`) — relevant if the LLM emits `EXECUTE format(...)`.

**Atlas `sqlcheck` rule codes (full reference for the analyzer spec):** Destructive **DS101–DS103**; data-dependent **MF101–MF104**; backward-incompatible **BC101–BC102**; constraint-deletion **CD101–CD103** *(Pro)*; concurrent-index **PG101–PG105** *(Pro)*; data-alignment **PG110**; blocking table changes **PG301–PG311** *(Pro)*; transaction safety **TX101/TX201** *(Pro)*; SQL-injection **SA101**; naming **NM101–NM106**; ownership **OW101/OW102** *(Pro)*; MySQL **MY101–MY136**; SQLite **LT101**. (The Pro-gated codes are the most valuable Postgres concurrency/blocking checks — use them as a specification, not a runtime dependency.)

This is the spec for terrabase's deterministic analyzer. Implement each as a pure function `(ast_node, pgVersion, context) → Diagnostic[]`, table-driven, so the LLM only drafts and the rules decide.

### Area 5 — Migration Execution & Ledger

**PRIMARY: `node-pg-migrate`** (`salsita/node-pg-migrate`)
- npm `node-pg-migrate`. License: **MIT**. TypeScript-friendly, Postgres-specific. Maintained by @Shinigami92.
- Programmatic API: exports a `runner(options)` function (`{ databaseUrl, dir, direction, schema, ... }`) you can call in-process — exactly what terrabase needs to apply after approval. It maintains its own migrations ledger table automatically and supports both SQL and JS migrations. Requires `pg`.
- Reuse verdict: Use its `runner()` for programmatic apply and its ledger for tracking. If you want full control of the applied SQL (since your SQL comes from the LLM+analyzer, not from migration files), you can either write LLM output to a migration file then run it, or use node-pg-migrate purely for the ledger schema and apply via `pg` in a transaction yourself.

**RUNNER-UP: `Umzug`** (MIT) — framework-agnostic runner; each migration is a module with `up`/`down`; you own the SQL and provide a storage backend for the ledger. Best if you want to define your own ledger and just need orchestration. Per npm trends (umzug 3.8.2): **1,273,223 weekly downloads and 2,103 GitHub stars**; it's the engine under Sequelize.

Others: **Drizzle Kit** (MIT, SQL-first, ~1M downloads) and **Kysely migrations** (MIT) are clean but ORM-coupled; **graphile-migrate** (MIT) is powerful but opinionated around a dev/commit workflow; **dbmate** (Go) and **Flyway/Liquibase** (Java) are shell-out only — avoid for an embeddable Node app.

Verdict: node-pg-migrate for the ledger + programmatic apply; consider owning the apply transaction yourself given the approval-gate requirement.

### Area 6 — Query Plan (EXPLAIN) Parsing & Visualization

**PRIMARY approach: run `EXPLAIN (ANALYZE, COSTS, VERBOSE, BUFFERS, FORMAT JSON)` and parse the JSON directly.** The JSON plan is a well-structured tree (`Node Type`, `Total Cost`, `Plan Rows`, `Actual Total Time`, `Shared Hit Blocks`, child `Plans[]`); you can walk it in TS with no dependency to extract scan types, cost/row/timing, and flag Seq Scans, bad row estimates, expensive sorts, etc.

**Reusable logic: `pev2`** (`dalibo/pev2`)
- Link: github.com/dalibo/pev2. License: **PostgreSQL License** (BSD-style permissive — the repo LICENSE reads "A very short, BSD-style license, used specifically for PostgreSQL"). Language: TypeScript/Vue.
- Its `PlanService` parses both TEXT and JSON plans and computes per-node timings, costs, rows, and highlights problems. The parsing logic (`src/filters.ts`, plan service) is reusable in TS even without the Vue UI.
- Reuse verdict: For headless terrabase, parse `FORMAT JSON` yourself for the analyzer; lift pev2's parsing/heuristics (self-time computation, cost/row ratio flags) as a reference. If you later add a UI, embed the pev2 Vue component. The PostgreSQL license permits reuse.

Others: `flame-explain` and `postgres-explain-visualizer` are related but pev2 is the actively-maintained standard.

### Area 7 — Index Advising

The winning architecture (used by both Dexter and crystaldba/postgres-mcp): **parse queries → extract candidate columns (WHERE/JOIN/ORDER BY/GROUP BY) → create hypothetical indexes with HypoPG → run EXPLAIN → keep the ones the planner actually chooses that lower cost.**

**HypoPG** (Postgres extension, `HypoPG/hypopg`) — License: **PostgreSQL License** (permissive). Create "what-if" indexes without building them (`hypopg_create_index('CREATE INDEX ...')`), then `EXPLAIN` shows whether the planner would use them, using Postgres's real cost model. Requires installing the extension in the target DB (`CREATE EXTENSION hypopg`); available on many managed providers. This is the core primitive — call it from terrabase over `pg`.

**Dexter** (`ankane/dexter`) — Ruby CLI. License: **MIT**. Algorithm to mirror: feed queries (from `pg_stat_statements` or logs) → parse/fingerprint with pg_query → generate single- and multi-column candidates → simulate with HypoPG → recommend indexes that improve cost (won't create unless `--create`). Reuse verdict: port the algorithm (it's simple and MIT), call HypoPG yourself; don't shell out to Ruby.

**crystaldba/postgres-mcp ("Postgres MCP Pro")** — Python. License: **MIT**. Its index tuning searches for the index *configuration* that best balances performance vs storage/maintenance cost, estimating benefit via HypoPG's "what-if" and sampling realistic constants from table statistics for normalized queries; it also offers an experimental "Optimization by LLM" loop (schema + plans → LLM proposes indexes → HypoPG validates → iterate). It has a two-tier design: Tier 1 (no extensions) checks catalogs for missing FK indexes, unused/duplicate indexes, excessive seq scans; Tier 2 (with HypoPG + pg_stat_statements) does full simulation. It uses `pglast` (GPL-3.0 — a Python libpg_query wrapper) to extract candidate columns from WHERE/JOIN/ORDER BY/GROUP BY. Reuse verdict: **This is the best open-source blueprint for terrabase's advisor** — MIT-licensed, algorithm documented. Mirror its two-tier approach and its HypoPG integration; replace its `pglast` candidate-extraction with your own libpg_query AST walk (avoiding the GPL dependency).

**Supabase `index_advisor`** (Postgres extension, Postgres/Apache-licensed) — SQL extension built on HypoPG that recommends indexes for a given query; another reusable option installed as an extension.

pganalyze's Index Advisor is **not open source** (commercial) — do not plan to reuse it.

### Area 8 — Ollama + Structured Output

**PRIMARY: `ollama` (official ollama-js)** — npm `ollama`. License: **MIT**.
- Pattern: `ollama.chat({ model, messages, format: <jsonSchema>, options:{temperature:0} })`, then `Schema.parse(JSON.parse(response.message.content))`. The `format` field accepts a full JSON Schema object (or `"json"`). Set `temperature: 0` for deterministic structured extraction.
- Zod → JSON Schema: use `zod-to-json-schema` (Zod 3) or Zod 4's built-in `z.toJSONSchema()` to feed the `format` field, then validate the response with the *same* Zod schema (single source of truth). Use `.describe()` on fields to guide the model, and wrap `parse()` in try/catch with a retry that feeds Zod's error path/message back to the model (small local models converge from specific errors). Note Ollama's `/api/chat` stream is newline-delimited JSON — buffer partial lines and parse once at the end.
- Reuse verdict: This is the exact stack terrabase specifies. Use `ollama` + `zod` + Zod-to-JSON-schema directly; do NOT add LangChain.js or Vercel AI SDK — they add overhead and abstraction you don't need for a single local provider (the Vercel AI SDK's `generateObject` is only worth it if you want provider-swapping later).

**Model tags**: `qwen2.5-coder` (Alibaba, **Apache-2.0** license) is the right family for SQL/schema reasoning — per Alibaba's official Qwen2.5-Coder blog, "Aider is a popular benchmark for code repair, and Qwen2.5-Coder-32B-Instruct scored 73.7, performing comparably to GPT-4o on Aider." It has FIM support. Pick by VRAM: `qwen2.5-coder:7b` (8GB), `:14b` (16GB), `:32b` (24GB, best quality). For long agentic context, `qwen3-coder:30b` (MoE, 256K context) is the newer option. Always pin the quantization tag (e.g., `qwen2.5-coder:32b-instruct-q4_K_M`) in production.

### Area 9 — Supporting Pieces

- **Real-Postgres integration tests — PRIMARY: `@testcontainers/postgresql`** (MIT). `new PostgreSqlContainer('postgres:16-alpine').start()` → `container.getConnectionUri()` → point `pg` at it. Excellent TS support, works in CI (GitHub Actions has Docker preinstalled; set `TESTCONTAINERS_RYUK_DISABLED=true` in CI). This is terrabase's proof standard — spin a real PG, apply migrations, assert the analyzer's verdicts against real lock behavior.
- **Connection-string parsing/redaction**: `pg-connection-string` (MIT, the parser `pg` itself uses) to parse DSNs; write a small redaction wrapper that masks the password before any logging. `pg` also accepts a `connectionString`. Never log the raw DSN.
- **Secret scanning in CI**: **gitleaks** (MIT, Go) — run as a GitHub Action / pre-commit hook to prevent DSNs and keys from being committed. Shell-out/CI-only, not a Node dep.
- **Validation**: `zod` (MIT) everywhere — MCP tool schemas, Ollama structured output, config parsing, and the ledger row shapes. It's already a peer dep of the MCP SDK.
- **Local migration/audit ledger schema**: reuse node-pg-migrate's `pgmigrations` table pattern, or define your own append-only ledger (id, migration_sql, safety_report_json, proposed_at, approved_by, applied_at, checksum). This is bespoke to terrabase (see "must build").

## BILL OF MATERIALS (install directly)

| Area | Recommended package (npm unless noted) | License |
|---|---|---|
| 1 — MCP server | `@modelcontextprotocol/sdk` | MIT |
| 1 — reference to study | `@bytebase/dbhub` (patterns only) | MIT |
| 2 — driver | `pg` | MIT |
| 2 — introspection | `pg-structure` (or `pg-introspection`) | MIT |
| 3 — SQL AST (core) | `libpg-query` (+ `pgsql-parser`, `@pgsql/traverse`) | MIT (parser: BSD/PostgreSQL) |
| 3 — pure-TS fallback | `pgsql-ast-parser` | MIT/BSD-style |
| 4 — safety rules | *(no dep)* port from squawk / strong_migrations / Atlas | rules are spec-only |
| 5 — migration runner/ledger | `node-pg-migrate` | MIT |
| 6 — EXPLAIN | *(no dep — parse `FORMAT JSON`)*; `pev2` for logic/UI | pev2: PostgreSQL |
| 7 — index advisor | HypoPG extension (DB-side) + mirror Dexter/crystaldba | HypoPG: PostgreSQL; Dexter/crystaldba: MIT |
| 8 — LLM client | `ollama` + `zod` + `zod-to-json-schema` | MIT |
| 8 — model | `qwen2.5-coder` (Ollama tag) | Apache-2.0 |
| 9 — integration tests | `@testcontainers/postgresql` | MIT |
| 9 — DSN parsing | `pg-connection-string` | MIT |
| 9 — CI secret scan | gitleaks (CI tool) | MIT |
| 9 — validation | `zod` | MIT |

## DO NOT REINVENT vs. MUST BUILD YOURSELF

**Do NOT reinvent (solid OSS to lean on):**
- SQL/DDL parsing → `libpg-query` (the real Postgres parser; never hand-roll DDL parsing).
- Schema introspection → `pg-structure`/`pg-introspection`.
- DB connectivity → `pg`.
- MCP protocol plumbing → `@modelcontextprotocol/sdk`.
- Migration ledger + programmatic apply → `node-pg-migrate`.
- Hypothetical-index cost simulation → HypoPG.
- EXPLAIN JSON structure → Postgres itself; borrow pev2 heuristics.
- LLM transport + JSON-schema constraint → `ollama` + `zod`.
- Real-DB test harness → `@testcontainers/postgresql`.

**MUST build yourself (bespoke to terrabase):**
- **The deterministic safety rule engine** — pure TS predicates over the libpg_query AST implementing the 30-rule list. This is the product's technical heart and no permissively-licensed drop-in exists (squawk is Rust with its own CST; Atlas's best checks are Pro-gated).
- **The two-phase approval-gating orchestration** — propose → safety-analyze → present report → require explicit confirmation → apply-in-transaction → record in ledger. No OSS provides this exact flow.
- **The MCP tool glue** — wiring inspect/propose/apply/explain/advise as `registerTool` handlers with Zod I/O schemas and structured content.
- **The append-only audit ledger schema** and its redaction/secret-hygiene layer.
- **The Ollama prompt/schema layer** for SQL/schema reasoning with retry-on-Zod-error — the reliability plumbing that keeps the LLM advisory-only while rules remain authoritative.
- **The multi-engine adapter port** (Stage 2) — a clean interface so Postgres is the first of several engines (study DBHub's adapter as a pattern).

## Caveats
- **squawk relicensed**: older npm/PyPI listings say GPL-3.0; the current source (master `Cargo.toml`, v2.59.0) is `Apache-2.0 OR MIT`. If you ever vendor squawk *code* (vs. re-implementing rules), pin to a commit and confirm the LICENSE at that commit.
- **Atlas licensing is nuanced**: the source is Apache-2.0, but the default distributed binary is under a proprietary EULA, and `atlas migrate lint` plus most Postgres concurrency/blocking checks (PG101–PG311, CD, TX, OW codes) are **Atlas Pro** (paid) as of v0.38. Use Atlas's rule *codes* as a specification only; do not build a runtime dependency on Atlas lint.
- **`pglast` is GPL-3.0** — do not use it as a dependency (it's the Python libpg_query wrapper crystaldba uses). Your Node equivalent (`libpg-query`, MIT) avoids this entirely.
- **node-sql-parser license** needs case-by-case verification before adoption; it has carried commercial-use notices. libpg_query (BSD/MIT) is cleaner.
- **squawk platform support**: historically Linux/macOS only (native libpg_query); a newer FAQ claims Windows support — verify at integration time. Moot if you port the rules rather than shell out.
- **HypoPG / pg_stat_statements are DB-side extensions** — they must be installed on the target Postgres (`CREATE EXTENSION`), which requires privileges and isn't available on every managed host. The advisor must degrade gracefully (crystaldba's Tier-1 catalog checks) when HypoPG is absent.
- **MCP SDK v2 churn**: the TypeScript SDK is mid-transition to a 2026-07-28 spec ("v2"); pin v1.x for production and track the migration.
- **Local model reliability**: small Qwen models will occasionally emit invalid JSON even with `format` constraints — the retry-with-Zod-error loop and `temperature:0` are mandatory, and the rule engine (not the model) must be the safety authority.
- Several star/download/date figures (e.g., DBHub 3k stars/258 forks, Umzug 1.27M weekly downloads/2,103 stars, squawk ~1k stars/~600k monthly downloads) come from GitHub headers, npm trends, and third-party aggregators captured mid-2026; treat them as approximate and re-check at integration time.