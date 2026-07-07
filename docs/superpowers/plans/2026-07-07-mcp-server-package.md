# apps/mcp-server Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Build `@terrabase-v2/mcp-server`, the stdio MCP server that exposes the 5 terrabase tools and orchestrates the two-phase, approval-gated migration flow. It is glue: it wires the already-built packages behind `@modelcontextprotocol/sdk` `registerTool` handlers with Zod I/O schemas and structured content. **The rule engine remains the sole safety authority; the LLM is advisory-only.**

**This is the last unit (8 of 8). All 7 packages it depends on are complete, committed, and green on `main`.**

## Tech Stack

- `@modelcontextprotocol/sdk` (MIT, **pin v1.x** — do not adopt the in-progress v2 spec) — `McpServer`, `registerTool`, `StdioServerTransport`.
- `pg` (Pool) for the live DB; `@terrabase-v2/{core,pg-safety,pg-introspect,pg-advisor,pg-migrate,llm}` via `workspace:*`; `zod`.
- Built with `tsup` (ESM). It is an **app**: it produces a runnable `dist/index.js` (with a `#!/usr/bin/env node` shebang) started via `node apps/mcp-server/dist/index.js` (and the root `pnpm mcp` script).

## Non-negotiables (design §2) — CRITICAL for a stdio server

- **NEVER write to stdout except JSON-RPC.** stdout is the transport. All logging is `console.error` (stderr). A stray `console.log` corrupts the protocol. Grep the final build for `console.log` — there must be none.
- All tool inputs validated by Zod (the SDK does this from `inputSchema`). All outputs typed via `outputSchema` + `structuredContent`.
- No secrets in logs/errors/responses. Redact DSNs (`redactDsn`) before any `console.error`. Map typed errors (`TerrabaseError.code`) to safe, user-facing messages — never leak stack traces or driver internals.
- Graceful degradation (design §7): missing DB / Ollama / HypoPG each yield a clear typed error, never a crash.

## Public API surface it consumes (captured from `main` — do not guess)

- `@terrabase-v2/core`: `loadConfig()→TerrabaseConfig {databaseUrl?, pgVersion, ollamaHost, ollamaModel, readOnly, lockTimeoutMs, statementTimeoutMs}`; errors `NoDatabaseError`, `NoLlmError`, `ReadOnlyError`, `TerrabaseError(code,…)`; `redactDsn`; `SafetyReport`/`SafetyReportSchema`; `summarize`.
- `@terrabase-v2/pg-safety`: `analyze(sql, {pgVersion?, inTransaction?}) → Promise<SafetyReport>`.
- `@terrabase-v2/pg-introspect`: `inspectSchema({client?|dsn?, schemas?, tables?}) → Promise<SchemaModel>`; `SchemaModel`.
- `@terrabase-v2/pg-advisor`: `parseExplain(json)→PlanTree`; `analyzePlan(tree,opts?)→PlanProblem[]`; `extractCandidates(sql)→Promise<Candidate[]>`; `adviseIndex(runner, sql, opts?)→Promise<Recommendation[]>`; `QueryRunner=(text,params?)=>Promise<{rows:unknown[]}>`.
- `@terrabase-v2/pg-migrate`: `computeChecksum(sql)`; `gate(report,{force,approvalToken?,readOnly})`; `splitStatements(sql)`; `initLedger(exec)`; `applyMigration(exec, ApplyMigrationArgs)→Promise<LedgerRow>`; `SqlExecutor`.
- `@terrabase-v2/llm`: `ollamaChat({host})→ChatFn`; `createLlmClient({chat,model})→LlmClient`; `draftMigration(client,{intent,schemaContext?,pgVersion?})→Promise<{sql,rationale?}>`.

## Architecture

```
apps/mcp-server/src/
  config.ts       loadConfig() wrapper; builds a lazy pg Pool from databaseUrl (undefined when absent)
  db.ts           getExecutor(): SqlExecutor|undefined + a QueryRunner adapter over pg.Pool; throws NoDatabaseError when absent
  llm.ts          getLlmClient(): LlmClient|undefined built from ollamaChat(config.ollamaHost)
  proposals.ts    in-memory Map<proposalId,{sql,report,checksum,pgVersion}> — the two-phase store (survives within a session; offline-safe)
  tools/inspect-schema.ts
  tools/propose-migration.ts
  tools/apply-migration.ts
  tools/explain-query.ts
  tools/advise-index.ts
  server.ts       builds McpServer, registerTool(...) for each, wires dependencies (config, db, llm, proposals)
  errors.ts       toToolError(err): maps TerrabaseError.code → { isError:true, content:[{type:'text',text: safeMsg}] }
  index.ts        #! shebang; main(): const server = buildServer(loadConfig()); await server.connect(new StdioServerTransport())
```

**Dependency injection for testability:** `buildServer(deps)` takes `{ config, executor?, runner?, llm?, proposals }` so unit tests exercise the tool handlers with fakes (fake `SqlExecutor` recording queries, fake `LlmClient`, in-memory proposal store) with **zero** network/DB/Ollama. The real `index.ts` wires the concrete implementations.

## The 5 tools (design §4)

1. **`inspect_schema`** — in `{schemas?:string[], tables?:string[]}` → `inspectSchema({client, schemas, tables})`. No DB → `NoDatabaseError`. Read-only.
2. **`propose_migration`** — in `{intent?:string, sql?:string, targetTables?:string[]}` (exactly one of intent|sql required). If `intent`: require an LLM (`NoLlmError` w/ guidance if absent); optionally `inspectSchema` for context if DB present; `draftMigration` → sql. Then `analyze(sql,{pgVersion,inTransaction:false})` → report. Store `{proposalId=randomUUID, sql, report, checksum=computeChecksum(sql)}`; if DB present, best-effort insert a `proposed` ledger row. **Applies nothing.** Out: `{proposalId, sql, report}`.
3. **`apply_migration`** — in `{proposalId:string, approvalToken:string, force?:boolean}`. `readOnly` → `ReadOnlyError`. Look up proposal (`PROPOSAL_NOT_FOUND` if absent); verify `computeChecksum(sql)===stored` (`PROPOSAL_MODIFIED`); `gate(report,{force,approvalToken,readOnly})`; `applyMigration(executor,{…,lockTimeoutMs,statementTimeoutMs})`. Out: the ledger row `{status, appliedAt, …}`.
4. **`explain_query`** — in `{sql:string, analyze?:boolean}`. Runs `EXPLAIN (FORMAT JSON[, ANALYZE, BUFFERS, VERBOSE, COSTS])` via the pool, `parseExplain` + `analyzePlan` → `{plan, problems}`. **Guard `analyze:true`** (it executes the query) — only allow on non-write statements / document the risk. No DB → `NoDatabaseError`.
5. **`advise_index`** — in `{sql:string}` → `adviseIndex(runner, sql)` (+ `extractCandidates` for context). Degrades to Tier-1 when HypoPG absent. No DB → `NoDatabaseError`. Out: `{recommendations, candidates}`.

## Two-phase flow (design §6)

`propose` (draft?→parse→analyze→store→return report+id) … caller reviews … `apply` (lookup→checksum→gate→BEGIN;SET LOCAL timeouts;run;COMMIT→ledger). `block` needs `force:true`+token; `warn` needs token; read-only refuses apply.

## Tasks (TDD; each: write failing test → red → implement → green → typecheck+lint → commit)

- [ ] **T1 Scaffold** `apps/mcp-server/{package.json,tsconfig.json,tsup.config.ts}` (copy conventions; add sdk+pg+workspace deps; `start` script + shebang/banner in tsup). `pnpm install` at root. Verify empty build.
- [ ] **T2 proposals.ts + errors.ts** — in-memory store (put/get/has) and `toToolError` code→message map. Unit-test both (pure).
- [ ] **T3 db.ts + llm.ts + config.ts** — lazy executor/runner over a Pool; NoDatabaseError when no url; LlmClient factory. Unit-test the absent-service branches with fakes.
- [ ] **T4 tool handlers** — one file + test each. Test the pure handler function (not the transport) with injected fakes: propose(sql) stores + returns report; propose(intent) w/o llm → NoLlmError; apply gating truth-table (block/warn/info × force/token/readOnly); apply checksum-mismatch → PROPOSAL_MODIFIED; apply unknown id → PROPOSAL_NOT_FOUND; inspect/explain/advise no-DB → NoDatabaseError; explain parses a fixture plan.
- [ ] **T5 server.ts** — `buildServer(deps)` registers all 5 tools with Zod schemas; a test asserts all 5 are registered with the right names and that a round-trip through an in-memory transport (SDK `InMemoryTransport`) returns structured content for a `propose_migration(sql)` call.
- [ ] **T6 index.ts** — shebang + `main()` (stdio connect). `console.error`-only. Grep the built `dist/index.js` for `console.log` → must be absent. Full `pnpm build && typecheck && lint && test` green.

## Self-review notes

- **Ground the SDK API by reading `node_modules/@modelcontextprotocol/sdk` types** before writing handlers — `registerTool` signature, `StdioServerTransport`, and how structured content is returned changed across 1.x minors. Pin the version you install.
- A live end-to-end MCP handshake test (spawning the server, speaking JSON-RPC over stdio) is optional and may be gated/skipped; the `InMemoryTransport` round-trip is the CI backbone.
- Scope boundary: this plan covers `apps/mcp-server` only.
