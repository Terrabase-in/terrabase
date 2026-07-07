# terrabase-v2 Intelligence Layer — Design

**Date:** 2026-07-08
**Status:** Approved (design confirmed with safety constraints folded in)
**Depends on:** `2026-07-08-terrabase-desktop-design.md` (the desktop app), the existing
`@terrabase-v2/*` engine packages, and the `mcp-server` app.

## 1. Goal

Add a **local-Qwen intelligence layer** that plans database changes (best-practice
reasoning), is triggered by Claude Code via a **skill that drives the existing MCP
tools**, and surfaces its activity — **a brief summary + the changes implemented,
grouped by project** — in the desktop app. It also backs a new **NL-SQL** screen in the
desktop.

The intelligence layer is **advisory only**. The deterministic `@terrabase-v2/pg-safety`
rule engine remains the sole safety authority; Qwen never gates or approves anything.

This design builds a **thin end-to-end vertical slice** that proves the whole loop, not
every tool at once.

## 2. Non-negotiable safety constraints

These are requirements, not preferences. They shaped the architecture below.

1. **Never apply (or test-apply) against the configured/connected database**
   (`TERRABASE_DATABASE_URL` / any Supabase connection). Every functional test that
   exercises `apply` MUST target a throwaway Postgres via `@testcontainers/postgresql`
   and assert the change landed there. If an ephemeral DB cannot be started, `apply` is
   **not tested** — test propose+analyze only and report `apply` as untested.
2. **No global skill against a single static connection.** A skill firing in project A
   must never route A's DB work to a server bound to project B's database. Enforced two
   ways at once: (a) per-invocation connection resolution from the calling project, and
   (b) the skill only fires in projects that declare a terrabase target.
3. **One real end-to-end proof** against ephemeral Postgres: English intent → Qwen draft
   (or graceful skip if Ollama is down) → analyze → apply → assert DB state changed →
   assert an activity record was written. `apply` is not `[PROVEN]` without this test.
4. **Attribute MCP-sourced records from the request/connection context, not
   `process.cwd()`.** Recommended model is `qwen2.5-coder:7b`; `qwen2.5-coder:3b` is the
   documented low-resource floor only.

### Environment reality (this build)

Docker is **not available** in the current environment. Therefore the `apply` e2e test
is authored and committed but **auto-skips** here, and is reported **`[WRITTEN]`, not
`[PROVEN]`**. It reaches `[PROVEN]` only when run where Docker is up. This is stated
honestly in the final report; nothing is faked.

## 3. The loop

```
Claude Code (in ANY project) begins DB work
   │  skill fires ONLY IF the project declares a terrabase target
   ▼
MCP tool (e.g. propose_migration), invoked WITH the calling project's context
   │  resolveTarget(ctx): explicit dsn → projectPath→DSN (discovery map) → NO_TARGET
   ├─ pg-safety.analyze()  → SafetyReport   (DETERMINISTIC — the authority)
   └─ llm.planChange()     → plan + summary (Qwen — ADVISORY, skipped if Ollama down)
   │
   ├─ append ActivityRecord → ~/.terrabase/activity.jsonl
   │     (project attributed from the resolved target, NOT process.cwd())
   ▼
returns report + plan → Claude summarizes to the user BRIEFLY
   │
   ▼  (desktop tails the log via fs.watch)
Desktop "Activity" view → summary + changes, grouped by project
```

The desktop's **NL-SQL** screen uses the same `draftMigration` + `planChange` +
activity-append path with `source: 'desktop'`, so both entry points feed one log.

## 4. Components

### 4.1 Activity log — `packages/core/src/activity.ts` (new)

Append-only **JSONL** at `~/.terrabase/activity.jsonl` (override:
`TERRABASE_ACTIVITY_LOG`). One record per line:

```ts
interface ActivityRecord {
  id: string;                 // opaque
  ts: string;                 // ISO-8601 (caller-supplied; core stays clock-free where testable)
  source: 'claude-code' | 'desktop';
  project: { path: string; name: string; targetId: string }; // targetId = host/db identity, NEVER a DSN
  tool: string;               // e.g. 'propose_migration'
  intent?: string;            // NL intent, if any
  verdict: 'ok' | 'info' | 'warn' | 'block';
  summary: string;            // one-line human summary (Qwen, or rule-based fallback)
  bestPractices: string[];    // Qwen advisory notes; [] when Ollama down
  changes: { sql: string; diagnostics: Diagnostic[] };
  status: 'proposed' | 'applied' | 'skipped';
}
```

- **Redaction:** every record passes through the existing `core/redact` before write.
  `project.targetId` is a host/db identity string, never a DSN or password.
- **API:** `appendActivity(record)` (atomic single-line append) and
  `readActivity({ limit? })` (parse JSONL, newest-first). Malformed lines are skipped,
  not fatal.
- **Placement:** in `@terrabase-v2/core` so both `mcp-server` and `desktop` reuse it
  without a new package. May be extracted to `@terrabase-v2/activity` later.

### 4.2 Qwen planning — `packages/llm/src/plan.ts` (new)

`planChange(client, args)` where `args = { sql?, intent?, schemaContext?, pgVersion?,
diagnostics? }` → Zod-validated:

```ts
const PlanSchema = z.object({
  summary: z.string(),            // one-line "what this change does"
  bestPractices: z.array(z.string()),
  steps: z.array(z.string()),     // ordered rollout steps
  risks: z.array(z.string()),
});
```

Advisory only; same schema-constrained + retry-on-Zod-error loop as `draftMigration`
(reuses `createLlmClient.generateStructured`). Distinct from `draftMigration`
(NL→SQL). On `NoLlmError` the caller skips planning and falls back to a rule-based
summary derived from the SafetyReport.

### 4.3 Connection resolution — `apps/mcp-server` (changed)

Replace the single static `connectionString` (`apps/mcp-server/src/db.ts`) with
`resolveTarget(ctx)` used by every DB-backed tool (apply/inspect/explain/advise):

1. `ctx.dsn` present → use it (tests point this at ephemeral PG; a project may declare
   its own).
2. else `ctx.projectPath` present → reuse the **discovery scanner's project→DSN
   mapping** to resolve *that project's* declared local Postgres.
3. else → return typed **`NO_TARGET`** and refuse. **Never** fall back to a global or
   production DSN for an arbitrary project.

`TERRABASE_DATABASE_URL` remains valid **only** as the desktop's / an explicitly
single-project server's own target — never an implicit catch-all for skill-routed work.

The DB-backed tool input schemas gain an optional `projectPath` (and internal `dsn` for
tests). `propose_migration`/`analyze` need no DB and are unaffected except for logging.

### 4.4 MCP `propose_migration` — activity + plan (changed)

After `analyze()`:
1. run `planChange` (skipped cleanly on `NoLlmError`; fallback summary from the report),
2. build an `ActivityRecord` attributed from the resolved target context,
3. `appendActivity(record)`,
4. return `{ report, plan }`.

Only `propose_migration` gains this in the slice; the other four tools follow the same
pattern later (deferred).

### 4.5 Claude skill — `.claude/skills/terrabase-db-changes/SKILL.md` (new)

- **Trigger:** DB / schema / migration / SQL work — **and only when the calling project
  declares a terrabase target** (a discoverable local Postgres, or an explicit
  `TERRABASE_DATABASE_URL` / `terrabase` config in *that* project). No declared target →
  the skill does not fire.
- **Behavior:** route the change through the MCP tools —
  `propose_migration` (passing the project context) → review the SafetyReport + Qwen
  plan → `apply_migration` **only after explicit user approval** → surface the Qwen
  summary + verdict **briefly**.
- **Install:** authored in-repo; a one-line note documents copying/symlinking it to
  `~/.claude/skills/` so it is available across projects. (Packaging as a shareable
  plugin is deferred.)

### 4.6 Desktop — two surfaces (changed)

- **NL-SQL** (atop `ProposeView`): a "Describe change in English" input → new IPC
  `draft` channel → `draftMigration` (Qwen) fills the SQL editor → existing
  analyze/apply flow. Graceful "AI unavailable" state when Ollama is down.
- **Activity view** (new sidebar item): reads the log via new IPC `listActivity`,
  **groups records by project**, renders summary + verdict + changes; live-updates via
  `fs.watch` on the log file → a push IPC event to the renderer.

## 5. Data flow — apply (real usage vs. tests)

- **Real usage:** after the approval gate, `apply_migration` targets the
  **per-invocation-resolved** project DB. This is the intended product behavior.
- **Tests:** `apply` runs **only** against an ephemeral testcontainers instance. A guard
  `ephemeralOnly(dsn)` throws unless the DSN is a throwaway testcontainers target,
  making it impossible for a test to reach `TERRABASE_DATABASE_URL`/Supabase.

## 6. Testing & capability tagging

Capabilities are tagged honestly: **`[WRITTEN]`** (code/test exists), **`[TESTED]`**
(passes with fakes/units), **`[PROVEN]`** (verified end-to-end against a real DB/model).

| Unit / test | Runs against | Reachable status here |
|---|---|---|
| `plan.ts` (fake `ChatFn`, schema+retry) | no DB | `[PROVEN]` |
| `activity.ts` (append/read/redaction/attribution) | no DB | `[PROVEN]` |
| `resolveTarget` (dsn / projectPath / NO_TARGET) | no DB | `[PROVEN]` |
| propose+analyze logs a record; degrades when Ollama down | no DB | `[PROVEN]` |
| bridge `draft` + `listActivity` | no DB | `[PROVEN]` |
| apply / inspect / explain integration | **ephemeral PG only** | `[WRITTEN]`, auto-skip (no Docker) |
| **e2e**: intent→draft(or skip)→analyze→apply→assert DB+activity | **ephemeral PG only** | `[WRITTEN]`, auto-skip (no Docker) |

- The e2e and all apply/DB integration tests **auto-skip** when Docker/testcontainers is
  unavailable (existing repo convention), and are reported `[WRITTEN]`, not `[PROVEN]`,
  in this environment.
- Qwen `planChange`/`draftMigration` are `[TESTED]` with fakes; `[PROVEN]` only if a real
  Ollama with `qwen2.5-coder` is reachable at build time (checked, not assumed).
- React views: manual smoke only (per the desktop design's convention).

## 7. Model & degradation

- Config default/recommended: `qwen2.5-coder:7b`. `.env.example` documents
  `qwen2.5-coder:3b` as the low-resource floor. A small availability check surfaces
  `ollama pull qwen2.5-coder:7b` when the model is missing.
- **Ollama down / model missing:** planning and drafting skip; the activity record is
  still written using the deterministic `pg-safety` summary; the UI shows "AI plan
  unavailable (Ollama offline)". The safety engine never depends on the LLM.

## 8. Scope

**In (this slice):** `activity.ts`; `plan.ts`; `resolveTarget` + per-invocation
connection context; `propose_migration` logging + planning; the `terrabase-db-changes`
skill; desktop NL-SQL input + Activity view; the test matrix in §6 including the authored
(auto-skipping) e2e; model default → 7b.

**Out (deferred):** wiring plan+logging into the other four MCP tools; apply-time
activity records from the skill path; Activity search/filtering; packaging the skill as a
shareable plugin; a dedicated `@terrabase-v2/activity` package.

## 9. Final report (to be produced after implementation)

Per constraint, the closing report will state: which DB each test ran against; the
skill's connection-resolution behavior; and the `[WRITTEN]/[TESTED]/[PROVEN]` status of
the apply path (expected `[WRITTEN]` here, absent Docker).
