---
name: terrabase-db-changes
description: Use when making Postgres schema or migration changes (CREATE/ALTER/DROP TABLE, indexes, columns, constraints, backfills) IN A PROJECT THAT DECLARES A TERRABASE TARGET (a TERRABASE_DATABASE_URL in its .env). Routes the change through terrabase's MCP tools for a deterministic safety analysis plus a local-Qwen plan, and logs it to the project-wise activity view. Do NOT use in projects without a declared terrabase target.
---

# terrabase DB changes

Route database schema/migration work through the terrabase MCP tools so every
change gets a deterministic safety verdict, an advisory local-Qwen plan, and an
activity record — instead of hand-writing and applying raw SQL.

## When this applies

BOTH must hold:
1. The task involves Postgres DDL/DML: CREATE/ALTER/DROP of tables, columns,
   indexes, constraints, types; backfills; or migrations.
2. The **calling project declares a terrabase target** — a `TERRABASE_DATABASE_URL`
   entry in the project's `.env` (or `.env.local`).

If the project has no declared target, DO NOT use this skill — the target
resolution will refuse (`NO_TARGET`) and you must not route the change to any
other database. Proceed with the project's own workflow instead.

## Procedure

1. **Propose.** Call `propose_migration` with the change. Pass the absolute
   project root as `projectPath` so the change is attributed and resolved against
   *this* project's target — never a global one. Provide either:
   - `sql`: the migration SQL, or
   - `intent`: a natural-language description (terrabase drafts SQL with Qwen).
2. **Review.** Read the returned `report` (the deterministic verdict is
   authoritative) and the `Plan:` summary. Surface to the user **briefly**: the
   verdict, one-line summary, and any `block`/`warn` diagnostics with their
   safe-rewrite suggestions.
3. **Apply only after explicit user approval.** If the user approves, call
   `apply_migration` with the `proposalId` and `approvalToken` from step 1. A
   `block` verdict additionally requires `force: true` — never set it without the
   user's explicit say-so.
4. **Report.** State what landed (or that it was proposed-only), and note that
   the activity is visible project-wise in the terrabase desktop app.

## Rules

- The deterministic safety engine — never the LLM — decides safety. Do not
  override a `block` verdict on the model's say-so.
- Never pass an explicit `dsn`; rely on `projectPath` resolution so a change can
  only reach the project's own declared database.
- Keep the user-facing summary short: verdict, summary, and the actionable
  diagnostics only.

## Install (make it available across projects)

Copy or symlink this skill into your user skills directory:

```bash
mkdir -p ~/.claude/skills
ln -s "$(pwd)/.claude/skills/terrabase-db-changes" ~/.claude/skills/terrabase-db-changes
```
