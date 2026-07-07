# Intelligence Layer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an advisory local-Qwen planning layer, triggered by Claude Code via a skill that drives the existing MCP tools, that logs each DB action to a shared activity log the desktop surfaces project-wise — plus an NL-SQL screen in the desktop.

**Architecture:** A new append-only JSONL activity log in `@terrabase-v2/core`; a new advisory `planChange` in `@terrabase-v2/llm`; per-invocation `resolveTarget` connection resolution in the MCP server (no static-DSN routing of arbitrary projects); `propose_migration` extended to run the plan pass and append an activity record via an injected sink; a scoped Claude skill; and desktop wiring for NL-SQL draft + a project-wise Activity view. The deterministic `pg-safety` engine remains the sole safety authority; Qwen is advisory and skipped cleanly when Ollama is down.

**Tech Stack:** TypeScript (ESM, `.js` import specifiers), Zod 4, vitest, `@modelcontextprotocol/sdk`, `pg`, `@testcontainers/postgresql`, Electron + React.

**COMMIT CONVENTION:** End every commit message body with this trailer line:
`Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>`
(Omitted from the short commands below for brevity — always append it.)

**Spec:** `docs/superpowers/specs/2026-07-08-intelligence-layer-design.md`

---

## File Structure

**New files**
- `packages/core/src/activity.ts` — `ActivityRecord` schema/type, `appendActivity`, `readActivity`, `activityLogPath`, `targetIdFromDsn`. Redacts before write.
- `packages/core/test/activity.test.ts` — unit tests (temp-file path; append/read/redaction/order).
- `packages/llm/src/plan.ts` — `PlanChangeSchema`/`PlanChange`, `PlanChangeArgs`, `planChange()`.
- `packages/llm/test/plan.test.ts` — unit tests (fake `ChatFn`).
- `apps/mcp-server/src/target.ts` — `resolveTarget(ctx)` + types; throws `NO_TARGET`.
- `apps/mcp-server/test/target.test.ts` — unit tests (dsn / projectPath / NO_TARGET).
- `apps/mcp-server/test/e2e-intelligence.test.ts` — ephemeral-PG e2e (auto-skips without Docker).
- `.claude/skills/terrabase-db-changes/SKILL.md` — the scoped Claude skill.
- `apps/desktop/src/renderer/src/components/ActivityView.tsx` — project-wise Activity view.
- `apps/desktop/test/intelligence.test.ts` — bridge tests for `draftSql` + `listActivity`.

**Modified files**
- `packages/core/src/errors.ts` — add `'NO_TARGET'` code + `NoTargetError`.
- `packages/core/src/index.ts` — export activity API + `NoTargetError`.
- `packages/llm/src/index.ts` — export plan API.
- `apps/mcp-server/src/deps.ts` — add `activity?` sink + `now?` clock to `ToolDeps`.
- `apps/mcp-server/src/tools/propose-migration.ts` — `projectPath` input; run `planChange`; append record.
- `apps/mcp-server/src/index.ts` — wire `appendActivity` + `now` into `buildServer`.
- `apps/mcp-server/test/helpers.ts` — add `ephemeralOnly(dsn)` guard + a scripted fake LLM helper.
- `.env.example` — document `qwen2.5-coder:3b` floor + `TERRABASE_ACTIVITY_LOG`.
- `apps/desktop/package.json` — add `@terrabase-v2/llm` dependency.
- `apps/desktop/src/shared/api.ts` — add `draft` + `listActivity` to `TerrabaseApi`; re-export `ActivityRecord`.
- `apps/desktop/src/main/bridge.ts` — add lazy LLM client, `draftSql`, `listActivity`.
- `apps/desktop/src/main/index.ts` — register `draft` + `listActivity` IPC handlers.
- `apps/desktop/src/preload/index.ts` — expose `draft` + `listActivity`.
- `apps/desktop/src/renderer/src/lib/api.ts` — re-export `ActivityRecord`.
- `apps/desktop/src/renderer/src/components/Sidebar.tsx` — add `activity` to `View` + `NAV`.
- `apps/desktop/src/renderer/src/App.tsx` — add `activity` title + render block.
- `apps/desktop/src/renderer/src/components/ProposeView.tsx` — add "describe in English" input.

**Deferred (NOT in this slice):** wiring plan+logging into the other four MCP tools; apply-time activity records; fs.watch push/live-tail (Activity view polls); full discovery-scanner reuse in `resolveTarget` (it reads the project's `.env` directly for now); a dedicated `@terrabase-v2/activity` package.

---

## Task 1: Activity log module (`@terrabase-v2/core`)

**Files:**
- Create: `packages/core/src/activity.ts`
- Test: `packages/core/test/activity.test.ts`

- [ ] **Step 1: Write the failing test**

Create `packages/core/test/activity.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp } from 'node:fs/promises';
import {
  appendActivity,
  readActivity,
  activityLogPath,
  targetIdFromDsn,
  type ActivityRecord,
} from '../src/activity.js';

function record(over: Partial<ActivityRecord> = {}): ActivityRecord {
  return {
    id: 'r1',
    ts: '2026-07-08T00:00:00.000Z',
    source: 'claude-code',
    project: { path: '/dev/acme', name: 'acme', targetId: 'localhost:5432/acme' },
    tool: 'propose_migration',
    verdict: 'warn',
    summary: 'Adds an index concurrently.',
    bestPractices: ['Use CREATE INDEX CONCURRENTLY'],
    changes: { sql: 'CREATE INDEX CONCURRENTLY i ON t (c);', diagnostics: [] },
    status: 'proposed',
    ...over,
  };
}

describe('activity log', () => {
  it('appends and reads records newest-first', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tb-act-'));
    const path = join(dir, 'activity.jsonl');
    await appendActivity(record({ id: 'A', ts: '2026-07-08T00:00:00.000Z' }), { path });
    await appendActivity(record({ id: 'B', ts: '2026-07-08T01:00:00.000Z' }), { path });
    const recs = await readActivity({ path });
    expect(recs.map((r) => r.id)).toEqual(['B', 'A']);
  });

  it('returns [] when the log file does not exist', async () => {
    const recs = await readActivity({ path: join(tmpdir(), 'tb-does-not-exist-xyz.jsonl') });
    expect(recs).toEqual([]);
  });

  it('skips malformed lines instead of throwing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tb-act-'));
    const path = join(dir, 'activity.jsonl');
    const { appendFile } = await import('node:fs/promises');
    await appendFile(path, 'not json\n', 'utf8');
    await appendActivity(record({ id: 'ok' }), { path });
    const recs = await readActivity({ path });
    expect(recs.map((r) => r.id)).toEqual(['ok']);
  });

  it('redacts DSN passwords in sql/summary/intent before writing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tb-act-'));
    const path = join(dir, 'activity.jsonl');
    await appendActivity(
      record({
        intent: 'connect postgres://u:secret@h:5432/db',
        summary: 'uses postgres://u:secret@h:5432/db',
        changes: { sql: "CREATE ROLE r; -- postgres://u:secret@h:5432/db", diagnostics: [] },
      }),
      { path },
    );
    const { readFile } = await import('node:fs/promises');
    const raw = await readFile(path, 'utf8');
    expect(raw).not.toContain('secret');
  });

  it('activityLogPath honors TERRABASE_ACTIVITY_LOG override', () => {
    expect(activityLogPath({ TERRABASE_ACTIVITY_LOG: '/custom/a.jsonl' })).toBe('/custom/a.jsonl');
    const def = activityLogPath({});
    expect(def.endsWith('/.terrabase/activity.jsonl')).toBe(true);
  });

  it('targetIdFromDsn yields a non-secret host:port/db identity', () => {
    expect(targetIdFromDsn('postgres://u:secret@myhost:6543/mydb')).toBe('myhost:6543/mydb');
    expect(targetIdFromDsn('postgres://u:secret@myhost:6543/mydb')).not.toContain('secret');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @terrabase-v2/core exec vitest run test/activity.test.ts`
Expected: FAIL — cannot resolve `../src/activity.js`.

- [ ] **Step 3: Write the implementation**

Create `packages/core/src/activity.ts`:

```ts
import { appendFile, readFile, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { SeveritySchema, DiagnosticSchema } from './types.js';
import { redactDsn, safeConnectionInfo } from './redact.js';

/** Resolve the shared cross-process activity log path. Env override wins. */
export function activityLogPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env['TERRABASE_ACTIVITY_LOG'];
  if (override && override.trim() !== '') return override;
  return join(homedir(), '.terrabase', 'activity.jsonl');
}

/** Non-secret identity of a target (host:port/db). NEVER a DSN or password. */
export function targetIdFromDsn(dsn: string): string {
  const info = safeConnectionInfo(dsn);
  return `${info.host ?? '?'}:${info.port ?? '?'}/${info.database ?? '?'}`;
}

export const ActivityProjectSchema = z.object({
  path: z.string(),
  name: z.string(),
  /** host:port/db identity — never a DSN. */
  targetId: z.string(),
});
export type ActivityProject = z.infer<typeof ActivityProjectSchema>;

export const ActivityRecordSchema = z.object({
  id: z.string(),
  ts: z.string(),
  source: z.enum(['claude-code', 'desktop']),
  project: ActivityProjectSchema,
  tool: z.string(),
  intent: z.string().optional(),
  verdict: z.union([SeveritySchema, z.literal('ok')]),
  summary: z.string(),
  bestPractices: z.array(z.string()),
  changes: z.object({ sql: z.string(), diagnostics: z.array(DiagnosticSchema) }),
  status: z.enum(['proposed', 'applied', 'skipped']),
});
export type ActivityRecord = z.infer<typeof ActivityRecordSchema>;

export interface AppendActivityOptions {
  /** Log file path; defaults to activityLogPath(). */
  path?: string;
}

export interface ReadActivityOptions {
  path?: string;
  /** Keep at most this many (after newest-first ordering). */
  limit?: number;
}

/** Defensive redaction of any DSN passwords that leaked into free-text fields. */
function redactRecord(r: ActivityRecord): ActivityRecord {
  return {
    ...r,
    ...(r.intent !== undefined ? { intent: redactDsn(r.intent) } : {}),
    summary: redactDsn(r.summary),
    changes: { ...r.changes, sql: redactDsn(r.changes.sql) },
  };
}

/** Append one record as a single JSONL line. Creates the directory as needed. */
export async function appendActivity(
  rec: ActivityRecord,
  opts: AppendActivityOptions = {},
): Promise<void> {
  const path = opts.path ?? activityLogPath();
  const safe = redactRecord(rec);
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, `${JSON.stringify(safe)}\n`, 'utf8');
}

/** Read records newest-first. Missing file → []. Malformed lines are skipped. */
export async function readActivity(opts: ReadActivityOptions = {}): Promise<ActivityRecord[]> {
  const path = opts.path ?? activityLogPath();
  let content: string;
  try {
    content = await readFile(path, 'utf8');
  } catch {
    return [];
  }
  const out: ActivityRecord[] = [];
  for (const line of content.split('\n')) {
    if (line.trim() === '') continue;
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      continue;
    }
    const parsed = ActivityRecordSchema.safeParse(json);
    if (parsed.success) out.push(parsed.data);
  }
  out.reverse();
  return opts.limit !== undefined ? out.slice(0, opts.limit) : out;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @terrabase-v2/core exec vitest run test/activity.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/activity.ts packages/core/test/activity.test.ts
git commit -m "feat(core): append-only JSONL activity log with redaction"
```

---

## Task 2: Export activity API + add `NO_TARGET` from core

**Files:**
- Modify: `packages/core/src/errors.ts`
- Modify: `packages/core/src/index.ts`

- [ ] **Step 1: Add the `NO_TARGET` code and error subclass**

In `packages/core/src/errors.ts`, add `'NO_TARGET'` to the `TerrabaseErrorCode` union (after `'READ_ONLY'`):

```ts
  | 'READ_ONLY'
  | 'NO_TARGET'
  | 'CONFIG_ERROR'
```

Then add this class after `NoLlmError` (near the other subclasses):

```ts
export class NoTargetError extends TerrabaseError {
  constructor(
    message = 'No database target for this invocation. Declare TERRABASE_DATABASE_URL in the calling project, or pass an explicit dsn.',
  ) {
    super('NO_TARGET', message);
    this.name = 'NoTargetError';
  }
}
```

- [ ] **Step 2: Export from the barrel**

In `packages/core/src/index.ts`, add `NoTargetError` to the errors export and add the activity export block:

```ts
export {
  TerrabaseError,
  ParseError,
  NoDatabaseError,
  NoLlmError,
  NoTargetError,
  ReadOnlyError,
  type TerrabaseErrorCode,
} from './errors.js';
```

Append at the end of the file:

```ts
export {
  activityLogPath,
  targetIdFromDsn,
  appendActivity,
  readActivity,
  ActivityRecordSchema,
  ActivityProjectSchema,
  type ActivityRecord,
  type ActivityProject,
  type AppendActivityOptions,
  type ReadActivityOptions,
} from './activity.js';
```

- [ ] **Step 3: Typecheck**

Run: `pnpm --filter @terrabase-v2/core typecheck`
Expected: PASS (no errors).

- [ ] **Step 4: Commit**

```bash
git add packages/core/src/errors.ts packages/core/src/index.ts
git commit -m "feat(core): export activity API and NO_TARGET error"
```

---

## Task 3: Advisory `planChange` (`@terrabase-v2/llm`)

**Files:**
- Create: `packages/llm/src/plan.ts`
- Test: `packages/llm/test/plan.test.ts`

- [ ] **Step 1: Write the failing test**

Create `packages/llm/test/plan.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { createLlmClient, type ChatFn, type ChatFnRequest } from '../src/client.js';
import { planChange } from '../src/plan.js';

function scriptedChat(contents: string[]): { chat: ChatFn; requests: ChatFnRequest[] } {
  const requests: ChatFnRequest[] = [];
  let i = 0;
  const chat: ChatFn = (req) => {
    requests.push(req);
    const content = contents[Math.min(i, contents.length - 1)] ?? '';
    i += 1;
    return Promise.resolve({ message: { content } });
  };
  return { chat, requests };
}

describe('planChange', () => {
  it('returns a validated advisory plan and includes the sql in the prompt', async () => {
    const { chat, requests } = scriptedChat([
      JSON.stringify({
        summary: 'Adds an index concurrently.',
        bestPractices: ['Use CONCURRENTLY'],
        steps: ['Run CREATE INDEX CONCURRENTLY'],
        risks: ['Longer build time'],
      }),
    ]);
    const client = createLlmClient({ chat, model: 'm' });

    const plan = await planChange(client, { sql: 'CREATE INDEX i ON t (c);', pgVersion: 16 });

    expect(plan.summary).toContain('index');
    expect(plan.bestPractices).toEqual(['Use CONCURRENTLY']);
    const userMsg = requests[0]?.messages.find((m) => m.role === 'user')?.content ?? '';
    expect(userMsg).toContain('CREATE INDEX i ON t (c);');
    expect(requests[0]?.options?.temperature).toBe(0);
  });

  it('surfaces provided diagnostics in the prompt so the model can address them', async () => {
    const { chat, requests } = scriptedChat([
      JSON.stringify({ summary: 's', bestPractices: [], steps: [], risks: [] }),
    ]);
    const client = createLlmClient({ chat, model: 'm' });

    await planChange(client, {
      sql: 'DROP TABLE users;',
      diagnostics: [
        {
          ruleId: 'ban-drop-table',
          severity: 'block',
          title: 'Drop table',
          message: 'Irreversible data loss',
          statementIndex: 0,
        },
      ],
    });

    const userMsg = requests[0]?.messages.find((m) => m.role === 'user')?.content ?? '';
    expect(userMsg).toContain('ban-drop-table');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @terrabase-v2/llm exec vitest run test/plan.test.ts`
Expected: FAIL — cannot resolve `../src/plan.js`.

- [ ] **Step 3: Write the implementation**

Create `packages/llm/src/plan.ts`:

```ts
import { z } from 'zod';
import type { Diagnostic } from '@terrabase-v2/core';
import type { LlmClient } from './client.js';

/**
 * Advisory plan for a proposed change. ADVISORY ONLY — the deterministic
 * `@terrabase-v2/pg-safety` engine, never this output, is the safety authority.
 * `.describe()` guides the small local model toward useful, terse output.
 */
export const PlanChangeSchema = z.object({
  summary: z.string().describe('One sentence: what this change does.'),
  bestPractices: z
    .array(z.string())
    .describe('Short best-practice notes specific to this change.'),
  steps: z.array(z.string()).describe('Ordered steps to roll the change out safely.'),
  risks: z.array(z.string()).describe('Risks or caveats to review before applying.'),
});

export type PlanChange = z.infer<typeof PlanChangeSchema>;

export interface PlanChangeArgs {
  /** The migration SQL to plan around (provide this or `intent`). */
  sql?: string;
  /** Natural-language intent, when no SQL exists yet. */
  intent?: string;
  /** Optional compact schema model to ground the plan. */
  schemaContext?: string;
  /** Optional target Postgres major version. */
  pgVersion?: number;
  /** Deterministic findings from the safety engine, for the model to address. */
  diagnostics?: Diagnostic[];
}

const SYSTEM_PROMPT = [
  'You are a senior Postgres migration reviewer.',
  'Given a proposed change (SQL or intent) and any deterministic safety findings,',
  'produce a brief, practical rollout plan: a one-line summary, best-practice notes,',
  'ordered steps, and risks. Prefer online-safe operations (CONCURRENTLY, NOT VALID',
  'then VALIDATE, add-nullable-then-backfill, short lock/statement timeouts).',
  'This is advisory: a deterministic engine decides safety, so do not claim the change',
  'is safe — just plan it well. Return a JSON object matching the schema — no prose,',
  'no markdown fences.',
].join(' ');

function buildPrompt(args: PlanChangeArgs): string {
  const parts: string[] = [];
  if (args.sql !== undefined) parts.push(`Proposed SQL:\n${args.sql}`);
  if (args.intent !== undefined) parts.push(`Intent: ${args.intent}`);
  if (args.pgVersion !== undefined) parts.push(`Target Postgres major version: ${args.pgVersion}.`);
  if (args.schemaContext !== undefined) parts.push(`Current schema context:\n${args.schemaContext}`);
  if (args.diagnostics !== undefined && args.diagnostics.length > 0) {
    const lines = args.diagnostics
      .map((d) => `- [${d.severity}] ${d.ruleId}: ${d.message}`)
      .join('\n');
    parts.push(`Deterministic safety findings to address:\n${lines}`);
  }
  parts.push('Produce the plan now.');
  return parts.join('\n\n');
}

/**
 * Produce an advisory rollout plan for a change using the local LLM. ADVISORY
 * ONLY. Callers must still rely on the deterministic safety engine for the
 * verdict; this only enriches the human-facing summary and best-practice notes.
 */
export function planChange(client: LlmClient, args: PlanChangeArgs): Promise<PlanChange> {
  return client.generateStructured(PlanChangeSchema, {
    system: SYSTEM_PROMPT,
    prompt: buildPrompt(args),
  });
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @terrabase-v2/llm exec vitest run test/plan.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Export from the barrel**

In `packages/llm/src/index.ts`, append:

```ts
export {
  planChange,
  PlanChangeSchema,
  type PlanChange,
  type PlanChangeArgs,
} from './plan.js';
```

- [ ] **Step 6: Typecheck + commit**

Run: `pnpm --filter @terrabase-v2/llm typecheck`
Expected: PASS.

```bash
git add packages/llm/src/plan.ts packages/llm/src/index.ts packages/llm/test/plan.test.ts
git commit -m "feat(llm): advisory planChange (summary/best-practices/steps/risks)"
```

---

## Task 4: Per-invocation `resolveTarget` (MCP server)

**Files:**
- Create: `apps/mcp-server/src/target.ts`
- Test: `apps/mcp-server/test/target.test.ts`

- [ ] **Step 1: Write the failing test**

Create `apps/mcp-server/test/target.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { TerrabaseError } from '@terrabase-v2/core';
import { resolveTarget } from '../src/target.js';

describe('resolveTarget', () => {
  it('uses an explicit dsn when provided', async () => {
    const t = await resolveTarget({ dsn: 'postgres://u@localhost:5999/x' });
    expect(t.dsn).toBe('postgres://u@localhost:5999/x');
  });

  it("reads the calling project's declared TERRABASE_DATABASE_URL from .env", async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tb-proj-'));
    await writeFile(
      join(dir, '.env'),
      'FOO=bar\nTERRABASE_DATABASE_URL=postgres://u:p@localhost:5433/proj\n',
      'utf8',
    );
    const t = await resolveTarget({ projectPath: dir });
    expect(t.dsn).toBe('postgres://u:p@localhost:5433/proj');
  });

  it('throws NO_TARGET when the project declares nothing and no dsn is given', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tb-proj-'));
    await expect(resolveTarget({ projectPath: dir })).rejects.toMatchObject({ code: 'NO_TARGET' });
  });

  it('throws NO_TARGET (typed) when neither dsn nor projectPath is given', async () => {
    const err = await resolveTarget({}).then(() => null).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TerrabaseError);
    expect((err as TerrabaseError).code).toBe('NO_TARGET');
  });

  it('never falls back to process env for an arbitrary project', async () => {
    const prev = process.env['TERRABASE_DATABASE_URL'];
    process.env['TERRABASE_DATABASE_URL'] = 'postgres://global:secret@prod/db';
    try {
      const dir = await mkdtemp(join(tmpdir(), 'tb-proj-'));
      await expect(resolveTarget({ projectPath: dir })).rejects.toMatchObject({ code: 'NO_TARGET' });
    } finally {
      if (prev === undefined) delete process.env['TERRABASE_DATABASE_URL'];
      else process.env['TERRABASE_DATABASE_URL'] = prev;
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @terrabase-v2/mcp-server exec vitest run test/target.test.ts`
Expected: FAIL — cannot resolve `../src/target.js`.

- [ ] **Step 3: Write the implementation**

Create `apps/mcp-server/src/target.ts`:

```ts
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NoTargetError } from '@terrabase-v2/core';

export interface ResolveTargetContext {
  /** Explicit DSN (tests point this at ephemeral PG; a project may declare its own). */
  dsn?: string | undefined;
  /** The calling project's root; its declared target is resolved from here. */
  projectPath?: string | undefined;
}

export interface ResolvedTarget {
  dsn: string;
}

const DSN_RE = /^\s*(?:export\s+)?TERRABASE_DATABASE_URL\s*=\s*(.+?)\s*$/m;

function unquote(v: string): string {
  const t = v.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

/** Read the project's declared Postgres target from its own `.env` files only. */
async function readProjectTarget(projectPath: string): Promise<string | undefined> {
  for (const name of ['.env', '.env.local']) {
    let content: string;
    try {
      content = await readFile(join(projectPath, name), 'utf8');
    } catch {
      continue;
    }
    const m = DSN_RE.exec(content);
    if (m && m[1]) {
      const dsn = unquote(m[1]);
      if (dsn !== '') return dsn;
    }
  }
  return undefined;
}

/**
 * Resolve the Postgres target for a SINGLE tool invocation.
 *
 * Order: explicit `dsn` → the calling project's own declared
 * `TERRABASE_DATABASE_URL` → `NO_TARGET`. It NEVER falls back to a global/static
 * process env DSN for an arbitrary project, so a skill firing in project A can
 * never reach project B's database.
 */
export async function resolveTarget(ctx: ResolveTargetContext): Promise<ResolvedTarget> {
  if (ctx.dsn && ctx.dsn.trim() !== '') return { dsn: ctx.dsn };
  if (ctx.projectPath && ctx.projectPath.trim() !== '') {
    const dsn = await readProjectTarget(ctx.projectPath);
    if (dsn) return { dsn };
  }
  throw new NoTargetError();
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @terrabase-v2/mcp-server exec vitest run test/target.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add apps/mcp-server/src/target.ts apps/mcp-server/test/target.test.ts
git commit -m "feat(mcp): per-invocation resolveTarget (no static-DSN routing)"
```

---

## Task 5: Inject activity sink + clock into `ToolDeps`

**Files:**
- Modify: `apps/mcp-server/src/deps.ts`

- [ ] **Step 1: Add the fields**

In `apps/mcp-server/src/deps.ts`, add this import at the top (with the other `@terrabase-v2/core` imports):

```ts
import type { ActivityRecord } from '@terrabase-v2/core';
```

Then add these two optional fields inside the `ToolDeps` interface (after `llm?`):

```ts
  /** Sink for intelligence-layer activity records. Default: appendActivity. */
  activity?: ((record: ActivityRecord) => void | Promise<void>) | undefined;
  /** Injectable clock so tool tests are deterministic. Default: Date-based ISO. */
  now?: (() => string) | undefined;
```

- [ ] **Step 2: Typecheck**

Run: `pnpm --filter @terrabase-v2/mcp-server typecheck`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add apps/mcp-server/src/deps.ts
git commit -m "feat(mcp): add activity sink + injectable clock to ToolDeps"
```

---

## Task 6: `propose_migration` runs the plan pass and logs activity

**Files:**
- Modify: `apps/mcp-server/src/tools/propose-migration.ts`
- Test: `apps/mcp-server/test/propose-activity.test.ts` (Create)

- [ ] **Step 1: Write the failing test**

Create `apps/mcp-server/test/propose-activity.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { createLlmClient, type ChatFn } from '@terrabase-v2/llm';
import type { ActivityRecord } from '@terrabase-v2/core';
import { proposeMigrationTool } from '../src/tools/propose-migration.js';
import { createProposalStore } from '../src/proposals.js';
import { makeConfig } from './helpers.js';

function fakeLlm(planJson: object) {
  const chat: ChatFn = () => Promise.resolve({ message: { content: JSON.stringify(planJson) } });
  return createLlmClient({ chat, model: 'fake' });
}

const PLAN = { summary: 'Creates table t.', bestPractices: ['ok'], steps: ['run it'], risks: [] };

describe('propose_migration activity logging', () => {
  it('appends a proposed record with the plan summary when an LLM is present', async () => {
    const records: ActivityRecord[] = [];
    const res = await proposeMigrationTool(
      { sql: 'CREATE TABLE t (id int);' },
      {
        config: makeConfig(),
        proposals: createProposalStore(),
        llm: fakeLlm(PLAN),
        activity: (r) => void records.push(r),
        now: () => '2026-07-08T00:00:00.000Z',
      },
    );

    expect(res.isError).toBeFalsy();
    expect(records).toHaveLength(1);
    expect(records[0]?.tool).toBe('propose_migration');
    expect(records[0]?.status).toBe('proposed');
    expect(records[0]?.summary).toBe('Creates table t.');
    expect(records[0]?.bestPractices).toEqual(['ok']);
    expect(records[0]?.changes.sql).toContain('CREATE TABLE t');
    expect(records[0]?.ts).toBe('2026-07-08T00:00:00.000Z');
  });

  it('still logs (with a rule-based summary) when no LLM is configured', async () => {
    const records: ActivityRecord[] = [];
    await proposeMigrationTool(
      { sql: 'DROP TABLE users;' },
      {
        config: makeConfig(),
        proposals: createProposalStore(),
        activity: (r) => void records.push(r),
        now: () => '2026-07-08T00:00:00.000Z',
      },
    );

    expect(records).toHaveLength(1);
    expect(records[0]?.verdict).toBe('block');
    expect(records[0]?.bestPractices).toEqual([]);
    expect(records[0]?.summary.length).toBeGreaterThan(0);
  });

  it('does nothing extra when no activity sink is injected (back-compat)', async () => {
    const res = await proposeMigrationTool(
      { sql: 'CREATE TABLE t (id int);' },
      { config: makeConfig(), proposals: createProposalStore() },
    );
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toBeDefined();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @terrabase-v2/mcp-server exec vitest run test/propose-activity.test.ts`
Expected: FAIL — `activity`/`now` not honored (records stays empty), or type error before that.

- [ ] **Step 3: Edit the tool**

In `apps/mcp-server/src/tools/propose-migration.ts`:

(a) Add these imports after the existing imports:

```ts
import { basename } from 'node:path';
import {
  targetIdFromDsn,
  type ActivityProject,
  type SafetyReport,
} from '@terrabase-v2/core';
import { planChange, type PlanChange } from '@terrabase-v2/llm';
import { resolveTarget } from '../target.js';
```

(b) Extend the input schema — add a `projectPath` field inside `inputObject` (after `targetTables`):

```ts
  projectPath: z
    .string()
    .optional()
    .describe('Absolute path of the calling project, used to attribute activity and resolve its target.'),
```

(c) Add these two module-level helpers just above `export async function proposeMigrationTool`:

```ts
/** Deterministic one-line summary from the report, used when no LLM plan exists. */
function ruleSummary(report: SafetyReport): string {
  if (report.verdict === 'ok') {
    return `${report.statementCount} statement(s), no safety findings.`;
  }
  return `${report.statementCount} statement(s), verdict ${report.verdict}, ${report.diagnostics.length} finding(s).`;
}

/** Best-effort project attribution from the calling project's declared target. */
async function attributionFor(projectPath: string | undefined): Promise<ActivityProject> {
  if (!projectPath) return { path: '(unknown)', name: '(unknown)', targetId: '(none)' };
  try {
    const { dsn } = await resolveTarget({ projectPath });
    return { path: projectPath, name: basename(projectPath), targetId: targetIdFromDsn(dsn) };
  } catch {
    return { path: projectPath, name: basename(projectPath), targetId: '(none)' };
  }
}
```

(d) Replace the block that builds `text` and returns (the tail of the `try`, from `const text =` through `return toolSuccess(...)`) with:

```ts
    // --- intelligence layer: advisory plan (skipped cleanly if Ollama down) ---
    let plan: PlanChange | undefined;
    if (deps.llm) {
      try {
        plan = await planChange(deps.llm, {
          ...(hasSql ? { sql } : { intent: input.intent as string }),
          pgVersion: deps.config.pgVersion,
          diagnostics: report.diagnostics,
        });
      } catch (err) {
        if (!(err instanceof NoLlmError)) throw err;
        // Ollama unreachable → advisory plan skipped; fall through to rule summary.
      }
    }
    const summary = plan?.summary ?? ruleSummary(report);

    if (deps.activity) {
      const project = await attributionFor(input.projectPath);
      await deps.activity({
        id: proposalId,
        ts: deps.now ? deps.now() : new Date().toISOString(),
        source: 'claude-code',
        project,
        tool: 'propose_migration',
        ...(input.intent !== undefined ? { intent: input.intent } : {}),
        verdict: report.verdict,
        summary,
        bestPractices: plan?.bestPractices ?? [],
        changes: { sql, diagnostics: report.diagnostics },
        status: 'proposed',
      });
    }

    const text =
      `Proposed ${proposalId}: verdict=${report.verdict}, ${report.statementCount} statement(s), ` +
      `${report.diagnostics.length} diagnostic(s). ${plan ? `Plan: ${plan.summary}` : summary} ` +
      `Review the report, then call apply_migration with this proposalId and approvalToken.`;
    return toolSuccess(text, { proposalId, sql, report, approvalToken });
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @terrabase-v2/mcp-server exec vitest run test/propose-activity.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Run the whole mcp-server suite (guard existing tests)**

Run: `pnpm --filter @terrabase-v2/mcp-server test`
Expected: PASS — existing `server.test.ts` still green (no `activity`/`now`/`llm` deps → unchanged structured content).

- [ ] **Step 6: Commit**

```bash
git add apps/mcp-server/src/tools/propose-migration.ts apps/mcp-server/test/propose-activity.test.ts
git commit -m "feat(mcp): propose_migration runs plan pass + logs activity record"
```

---

## Task 7: Wire the real activity sink + clock in the server entrypoint

**Files:**
- Modify: `apps/mcp-server/src/index.ts`

- [ ] **Step 1: Add the import**

In `apps/mcp-server/src/index.ts`, add `appendActivity` to the `@terrabase-v2/core` import line:

```ts
import { loadConfig, redactDsn, TerrabaseError, appendActivity } from '@terrabase-v2/core';
```

- [ ] **Step 2: Pass the sink + clock into buildServer**

Change the `buildServer({ ... })` call to include `activity` and `now`:

```ts
  const server = buildServer({
    config,
    proposals,
    llm,
    activity: (record) => appendActivity(record),
    now: () => new Date().toISOString(),
    ...(db ? { executor: db.executor, runner: db.runner } : {}),
  });
```

- [ ] **Step 3: Typecheck + build**

Run: `pnpm --filter @terrabase-v2/mcp-server typecheck && pnpm --filter @terrabase-v2/mcp-server build`
Expected: PASS (build emits `dist/index.js`).

- [ ] **Step 4: Commit**

```bash
git add apps/mcp-server/src/index.ts
git commit -m "feat(mcp): wire appendActivity + clock into stdio entrypoint"
```

---

## Task 8: End-to-end proof against ephemeral Postgres (auto-skipping)

**Files:**
- Modify: `apps/mcp-server/test/helpers.ts`
- Modify: `apps/mcp-server/package.json` (add `@testcontainers/postgresql` devDependency)
- Test: `apps/mcp-server/test/e2e-intelligence.test.ts` (Create)

> **Honesty note:** Docker is unavailable in the current environment, so this test AUTO-SKIPS here and is reported **[WRITTEN], not [PROVEN]**. It reaches [PROVEN] only where Docker is running. It NEVER targets `TERRABASE_DATABASE_URL`/Supabase — the `ephemeralOnly` guard enforces that.

- [ ] **Step 1: Add the `@testcontainers/postgresql` devDependency**

In `apps/mcp-server/package.json`, add to `devDependencies`:

```json
    "@testcontainers/postgresql": "^10.13.2",
```

Run: `pnpm install`
Expected: lockfile updates, install succeeds.

- [ ] **Step 2: Add the `ephemeralOnly` guard to test helpers**

Append to `apps/mcp-server/test/helpers.ts`:

```ts
/**
 * Refuse any DSN that is not a throwaway testcontainers target. Makes it
 * impossible for an apply test to touch the configured/production database.
 */
export function ephemeralOnly(dsn: string): string {
  const configured = process.env['TERRABASE_DATABASE_URL'];
  if (configured && dsn === configured) {
    throw new Error('ephemeralOnly: refusing to run apply against TERRABASE_DATABASE_URL');
  }
  let url: URL;
  try {
    url = new URL(dsn);
  } catch {
    throw new Error('ephemeralOnly: unparseable DSN');
  }
  const localHosts = new Set(['localhost', '127.0.0.1', '::1']);
  if (!localHosts.has(url.hostname)) {
    throw new Error(`ephemeralOnly: non-local host ${url.hostname}`);
  }
  if (url.port === '' || url.port === '5432') {
    throw new Error('ephemeralOnly: refusing default port 5432 (looks non-ephemeral)');
  }
  return dsn;
}
```

- [ ] **Step 3: Write the e2e test**

Create `apps/mcp-server/test/e2e-intelligence.test.ts`:

```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client } from 'pg';
import { initLedger, type SqlExecutor } from '@terrabase-v2/pg-migrate';
import { createLlmClient, type ChatFn } from '@terrabase-v2/llm';
import type { ActivityRecord } from '@terrabase-v2/core';
import { buildServer } from '../src/server.js';
import { createProposalStore } from '../src/proposals.js';
import { makeConfig, ephemeralOnly } from './helpers.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';

// Full loop against a REAL ephemeral Postgres: English intent -> (faked Qwen)
// draft -> deterministic analyze -> apply -> assert DB changed -> assert an
// activity record was written. Auto-skips when Docker is unavailable.
let container: StartedPostgreSqlContainer | undefined;
let client: Client | undefined;
let exec: SqlExecutor | undefined;
let skipReason: string | undefined;

// A fake "Qwen" that drafts SQL for the intent, then answers the plan call.
function fakeQwen(): ChatFn {
  let call = 0;
  return () => {
    call += 1;
    const content =
      call === 1
        ? JSON.stringify({ sql: 'CREATE TABLE widgets (id int primary key);' })
        : JSON.stringify({
            summary: 'Creates the widgets table.',
            bestPractices: ['Add a primary key'],
            steps: ['CREATE TABLE widgets'],
            risks: [],
          });
    return Promise.resolve({ message: { content } });
  };
}

beforeAll(async () => {
  if (process.env['SKIP_DB_TESTS']) {
    skipReason = 'SKIP_DB_TESTS set';
    return;
  }
  try {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    const uri = ephemeralOnly(container.getConnectionUri());
    const c = new Client({ connectionString: uri });
    await c.connect();
    client = c;
    exec = { query: (text, params) => c.query(text, params) };
    await initLedger(exec);
  } catch (err) {
    skipReason = `Docker unavailable: ${err instanceof Error ? err.name : 'error'}`;
  }
}, 180_000);

afterAll(async () => {
  await client?.end();
  await container?.stop();
});

describe('intelligence e2e (ephemeral PG)', () => {
  it('intent -> draft -> analyze -> apply lands on the DB and logs activity', async (ctx) => {
    const e = exec;
    const c = client;
    if (!e || !c) {
      ctx.skip(skipReason ?? 'Docker unavailable');
      return;
    }

    const records: ActivityRecord[] = [];
    const server = buildServer({
      config: makeConfig(),
      proposals: createProposalStore(),
      llm: createLlmClient({ chat: fakeQwen(), model: 'fake' }),
      executor: e,
      activity: (r) => void records.push(r),
      now: () => '2026-07-08T00:00:00.000Z',
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    const mcp = new McpClient({ name: 't', version: '0.0.0' });
    await mcp.connect(ct);

    const proposed = (await mcp.callTool({
      name: 'propose_migration',
      arguments: { intent: 'create a widgets table' },
    })) as { structuredContent: { proposalId: string; approvalToken: string } };
    const { proposalId, approvalToken } = proposed.structuredContent;

    const applied = (await mcp.callTool({
      name: 'apply_migration',
      arguments: { proposalId, approvalToken },
    })) as { isError?: boolean; structuredContent: { status: string } };
    expect(applied.isError).toBeFalsy();
    expect(applied.structuredContent.status).toBe('applied');

    const check = await c.query(
      "SELECT to_regclass('public.widgets') AS t",
    );
    expect((check.rows[0] as { t: string | null }).t).toBe('widgets');

    expect(records.some((r) => r.tool === 'propose_migration' && r.status === 'proposed')).toBe(true);

    await mcp.close();
  });
});
```

- [ ] **Step 4: Run it (auto-skip expected here)**

Run: `pnpm --filter @terrabase-v2/mcp-server exec vitest run test/e2e-intelligence.test.ts`
Expected (no Docker): the suite runs, the single test is **skipped** with reason "Docker unavailable" — exit code 0. Where Docker is running: it PASSES and proves the apply path.

- [ ] **Step 5: Commit**

```bash
git add apps/mcp-server/test/helpers.ts apps/mcp-server/test/e2e-intelligence.test.ts apps/mcp-server/package.json pnpm-lock.yaml
git commit -m "test(mcp): ephemeral-PG e2e for intent->apply->activity (auto-skips)"
```

---

## Task 9: The scoped Claude skill

**Files:**
- Create: `.claude/skills/terrabase-db-changes/SKILL.md`

- [ ] **Step 1: Write the skill**

Create `.claude/skills/terrabase-db-changes/SKILL.md`:

```markdown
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
```

- [ ] **Step 2: Sanity-check the frontmatter**

Run: `head -4 .claude/skills/terrabase-db-changes/SKILL.md`
Expected: shows the YAML frontmatter with `name:` and `description:`.

- [ ] **Step 3: Commit**

```bash
git add .claude/skills/terrabase-db-changes/SKILL.md
git commit -m "feat(skill): scoped terrabase-db-changes skill (per-project target)"
```

---

## Task 10: `.env.example` documentation

**Files:**
- Modify: `.env.example`

- [ ] **Step 1: Edit the Ollama + behaviour sections**

In `.env.example`, replace the Ollama model line and add the activity-log line. The model block becomes:

```bash
# --- Ollama (advisory LLM; the server runs without it) ---
OLLAMA_HOST=http://127.0.0.1:11434
# Recommended model. For low-resource machines, the floor is qwen2.5-coder:3b
# (smaller/faster, weaker SQL quality). Install with: ollama pull qwen2.5-coder:7b
OLLAMA_MODEL=qwen2.5-coder:7b
```

And add under the behaviour section:

```bash
# Shared cross-process activity log the desktop reads (project-wise). Defaults to
# ~/.terrabase/activity.jsonl when unset.
TERRABASE_ACTIVITY_LOG=
```

- [ ] **Step 2: Commit**

```bash
git add .env.example
git commit -m "docs(env): recommend qwen2.5-coder:7b (3b floor) + activity log path"
```

---

## Task 11: Desktop bridge — LLM draft + activity read

**Files:**
- Modify: `apps/desktop/package.json`
- Modify: `apps/desktop/src/shared/api.ts`
- Modify: `apps/desktop/src/main/bridge.ts`
- Test: `apps/desktop/test/intelligence.test.ts` (Create)

- [ ] **Step 1: Add the llm dependency**

In `apps/desktop/package.json`, add to `dependencies`:

```json
    "@terrabase-v2/llm": "workspace:*",
```

Run: `pnpm install`
Expected: install succeeds.

- [ ] **Step 2: Extend the API types**

In `apps/desktop/src/shared/api.ts`, add this re-export near the top (after the existing `export type { SafetyReport } ...` line):

```ts
export type { ActivityRecord } from '@terrabase-v2/core';
```

Add a `DraftResult` interface (near `Proposal`):

```ts
export interface DraftResult {
  sql: string;
  rationale?: string;
}
```

Add these two methods to the `TerrabaseApi` interface (after `activeConnection()`):

```ts
  /** Draft SQL from a natural-language intent via the advisory LLM. */
  draft(intent: string, pgVersion?: number): Promise<DraftResult>;
  /** Read recent intelligence-layer activity (newest-first). */
  listActivity(): Promise<import('@terrabase-v2/core').ActivityRecord[]>;
```

- [ ] **Step 3: Write the failing test**

Create `apps/desktop/test/intelligence.test.ts`:

```ts
import { describe, it, expect, beforeAll } from 'vitest';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

beforeAll(() => {
  delete process.env['TERRABASE_DATABASE_URL'];
});

describe('desktop intelligence bridge', () => {
  it('draftSql returns parsed SQL from an injected advisory client', async () => {
    const { draftSql } = await import('../src/main/bridge');
    const { createLlmClient, type ChatFn } = await import('@terrabase-v2/llm');
    const chat: ChatFn = () =>
      Promise.resolve({
        message: { content: JSON.stringify({ sql: 'CREATE INDEX CONCURRENTLY i ON t (c);' }) },
      });
    const client = createLlmClient({ chat, model: 'fake' });
    const res = await draftSql('add an index on t.c', 16, client);
    expect(res.sql).toContain('CREATE INDEX CONCURRENTLY');
  });

  it('listActivity reads the shared log newest-first', async () => {
    const path = join(tmpdir(), `tb-desktop-activity-${Date.now()}.jsonl`);
    process.env['TERRABASE_ACTIVITY_LOG'] = path;
    const { appendActivity } = await import('@terrabase-v2/core');
    const base = {
      source: 'desktop' as const,
      project: { path: '/dev/x', name: 'x', targetId: 'localhost:5555/x' },
      tool: 'propose_migration',
      verdict: 'ok' as const,
      summary: 's',
      bestPractices: [],
      changes: { sql: 'SELECT 1;', diagnostics: [] },
      status: 'proposed' as const,
    };
    await appendActivity({ ...base, id: 'A', ts: '2026-07-08T00:00:00.000Z' }, { path });
    await appendActivity({ ...base, id: 'B', ts: '2026-07-08T01:00:00.000Z' }, { path });
    const { listActivity } = await import('../src/main/bridge');
    const recs = await listActivity();
    expect(recs[0]?.id).toBe('B');
  });
});
```

- [ ] **Step 4: Run it to verify it fails**

Run: `pnpm --filter @terrabase-v2/desktop exec vitest run test/intelligence.test.ts`
Expected: FAIL — `draftSql`/`listActivity` are not exported from the bridge.

- [ ] **Step 5: Implement in the bridge**

In `apps/desktop/src/main/bridge.ts`:

(a) Add these imports (after the existing `@terrabase-v2/*` imports):

```ts
import { createLlmClient, ollamaChat, draftMigration, type LlmClient } from '@terrabase-v2/llm';
import { readActivity, type ActivityRecord } from '@terrabase-v2/core';
import type { DraftResult } from '../shared/api';
```

(b) Add a lazy client accessor (after the `currentPool()` function):

```ts
let llmClient: LlmClient | undefined;
/** The advisory LLM client, built lazily from config. */
function getLlm(): LlmClient {
  if (!llmClient) {
    const chat = ollamaChat({ host: config.ollamaHost });
    llmClient = createLlmClient({ chat, model: config.ollamaModel });
  }
  return llmClient;
}
```

(c) Add the two exported functions (after `activeConnection()`):

```ts
/**
 * Draft SQL from a natural-language intent via the advisory LLM. The draft is
 * ADVISORY — the caller re-runs it through analyze() before proposing/applying.
 * Throws NoLlmError when Ollama is unreachable (the UI degrades gracefully).
 * `client` is an injection seam for tests; production uses the lazy default.
 */
export async function draftSql(
  intent: string,
  pgVersion?: number,
  client: LlmClient = getLlm(),
): Promise<DraftResult> {
  const draft = await draftMigration(client, {
    intent,
    ...(pgVersion !== undefined ? { pgVersion } : {}),
  });
  return draft;
}

/** Read recent intelligence-layer activity from the shared log (newest-first). */
export async function listActivity(): Promise<ActivityRecord[]> {
  return readActivity({ limit: 200 });
}
```

- [ ] **Step 6: Run the test to verify it passes**

Run: `pnpm --filter @terrabase-v2/desktop exec vitest run test/intelligence.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 7: Commit**

```bash
git add apps/desktop/package.json apps/desktop/src/shared/api.ts apps/desktop/src/main/bridge.ts apps/desktop/test/intelligence.test.ts pnpm-lock.yaml
git commit -m "feat(desktop): bridge draftSql + listActivity"
```

---

## Task 12: Desktop IPC wiring for `draft` + `listActivity`

**Files:**
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/preload/index.ts`
- Modify: `apps/desktop/src/renderer/src/lib/api.ts`

- [ ] **Step 1: Register the main-process handlers**

In `apps/desktop/src/main/index.ts`, inside `registerIpc()`, add after the `activeConnection` handler:

```ts
  ipcMain.handle('draft', (_e, intent: string, pgVersion?: number) =>
    bridge.draftSql(intent, pgVersion),
  );
  ipcMain.handle('listActivity', () => bridge.listActivity());
```

- [ ] **Step 2: Expose them in preload**

In `apps/desktop/src/preload/index.ts`, add to the `api` object (after `activeConnection`):

```ts
  draft: (intent: string, pgVersion?: number) => ipcRenderer.invoke('draft', intent, pgVersion),
  listActivity: () => ipcRenderer.invoke('listActivity'),
```

- [ ] **Step 3: Re-export the ActivityRecord type for the renderer**

In `apps/desktop/src/renderer/src/lib/api.ts`, add `ActivityRecord` to the `export type { ... }` list:

```ts
export type {
  ActivityRecord,
  ActiveConnection,
  AnalyzeOpts,
  ConfigView,
  DbEntry,
  DbResult,
  DiscoverResult,
  LedgerEntry,
  ProjectGroup,
  Proposal,
  SafetyReport,
  ServerProbe,
  Verdict,
} from '../../../shared/api';
```

- [ ] **Step 4: Typecheck**

Run: `pnpm --filter @terrabase-v2/desktop typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/main/index.ts apps/desktop/src/preload/index.ts apps/desktop/src/renderer/src/lib/api.ts
git commit -m "feat(desktop): IPC channels for draft + listActivity"
```

---

## Task 13: Activity view (project-wise)

**Files:**
- Create: `apps/desktop/src/renderer/src/components/ActivityView.tsx`
- Modify: `apps/desktop/src/renderer/src/components/Sidebar.tsx`
- Modify: `apps/desktop/src/renderer/src/App.tsx`

- [ ] **Step 1: Create the component**

Create `apps/desktop/src/renderer/src/components/ActivityView.tsx`:

```tsx
import { useEffect, useState } from 'react';
import { api, type ActivityRecord } from '../lib/api';

const VERDICT_COLOR: Record<string, string> = {
  ok: '#10b981',
  info: '#0ea5e9',
  warn: '#f59e0b',
  block: '#f43f5e',
};

interface Group {
  path: string;
  name: string;
  records: ActivityRecord[];
}

function groupByProject(records: ActivityRecord[]): Group[] {
  const map = new Map<string, Group>();
  for (const r of records) {
    let g = map.get(r.project.path);
    if (!g) {
      g = { path: r.project.path, name: r.project.name, records: [] };
      map.set(r.project.path, g);
    }
    g.records.push(r);
  }
  return [...map.values()];
}

export function ActivityView() {
  const [records, setRecords] = useState<ActivityRecord[]>([]);
  const [loading, setLoading] = useState(false);

  async function load() {
    setLoading(true);
    try {
      setRecords(await api.listActivity());
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const groups = groupByProject(records);

  return (
    <div className="panel" style={{ maxWidth: 860, margin: '0 auto' }}>
      <div className="panel-head">
        <span className="label">
          Intelligence activity {records.length ? `· ${records.length} record(s)` : ''}
        </span>
        <button className="btn" disabled={loading} onClick={() => void load()}>
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>
      <div className="panel-body">
        {groups.length === 0 ? (
          <div className="empty">
            No activity yet. Run a migration via Claude Code or the Propose screen.
          </div>
        ) : null}
        {groups.map((g) => (
          <div key={g.path} style={{ marginBottom: 18 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 8 }}>
              <span style={{ fontWeight: 650 }}>{g.name}</span>
              <span className="rule" style={{ fontFamily: 'var(--mono)', fontSize: 11 }}>
                {g.path}
              </span>
            </div>
            {g.records.map((r) => (
              <div key={r.id} className="diag" style={{ borderLeftColor: 'var(--border-strong)' }}>
                <div className="diag-head">
                  <span
                    className="chip"
                    style={{ background: VERDICT_COLOR[r.verdict] ?? '#64748b', color: '#0b0e12' }}
                  >
                    {r.verdict}
                  </span>
                  <span className="title">{r.tool}</span>
                  <span className="rule">{r.status}</span>
                  <span className="rule" style={{ marginLeft: 'auto' }}>
                    {r.ts}
                  </span>
                </div>
                <div className="msg">{r.summary}</div>
                {r.bestPractices.length > 0 ? (
                  <ul style={{ margin: '6px 0 0 16px', padding: 0, fontSize: 12 }}>
                    {r.bestPractices.map((b, i) => (
                      <li key={i}>{b}</li>
                    ))}
                  </ul>
                ) : null}
                <pre
                  className="sql"
                  style={{ marginTop: 8, maxHeight: 120, overflow: 'auto', whiteSpace: 'pre-wrap' }}
                >
                  {r.changes.sql}
                </pre>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Add the nav item**

In `apps/desktop/src/renderer/src/components/Sidebar.tsx`, extend the `View` union and `NAV`:

```tsx
export type View = 'databases' | 'propose' | 'activity' | 'history' | 'settings';

const NAV: { id: View; label: string; icon: string }[] = [
  { id: 'databases', label: 'Databases', icon: '⛁' },
  { id: 'propose', label: 'Propose', icon: '◈' },
  { id: 'activity', label: 'Activity', icon: '✳' },
  { id: 'history', label: 'History', icon: '▤' },
  { id: 'settings', label: 'Settings', icon: '⚙' },
];
```

- [ ] **Step 3: Route the view in App.tsx**

In `apps/desktop/src/renderer/src/App.tsx`:

(a) Add the import:

```tsx
import { ActivityView } from './components/ActivityView';
```

(b) Add the title to `TITLES`:

```tsx
const TITLES: Record<View, string> = {
  databases: 'Databases',
  propose: 'Propose migration',
  activity: 'Intelligence activity',
  history: 'Migration history',
  settings: 'Settings',
};
```

(c) Add the render block (after the `propose` block):

```tsx
          {view === 'activity' ? <ActivityView /> : null}
```

- [ ] **Step 4: Typecheck + build**

Run: `pnpm --filter @terrabase-v2/desktop typecheck && pnpm --filter @terrabase-v2/desktop build`
Expected: PASS (renderer builds).

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/renderer/src/components/ActivityView.tsx apps/desktop/src/renderer/src/components/Sidebar.tsx apps/desktop/src/renderer/src/App.tsx
git commit -m "feat(desktop): project-wise Activity view"
```

---

## Task 14: NL-SQL input on the Propose screen

**Files:**
- Modify: `apps/desktop/src/renderer/src/components/ProposeView.tsx`

- [ ] **Step 1: Add draft state + handler**

In `apps/desktop/src/renderer/src/components/ProposeView.tsx`, add these state hooks after the existing `useState` calls (after `const [loading, setLoading] = useState(false);`):

```tsx
  const [intent, setIntent] = useState('');
  const [drafting, setDrafting] = useState(false);
  const [draftMsg, setDraftMsg] = useState<string | null>(null);
```

Add this handler after the `run` function:

```tsx
  async function draft() {
    if (intent.trim() === '') return;
    setDrafting(true);
    setDraftMsg(null);
    try {
      const d = await api.draft(intent, pgVersion);
      setSql(d.sql);
      setDraftMsg(d.rationale ?? 'Draft inserted below — review, then Analyze.');
    } catch {
      setDraftMsg('AI unavailable (Ollama offline). Write SQL directly below.');
    } finally {
      setDrafting(false);
    }
  }
```

- [ ] **Step 2: Add the input block**

In the same file, insert this block immediately after the opening `<div className="panel">` of the left panel (i.e., right before the existing `<div className="panel-head">` that contains "Migration SQL"):

```tsx
        <div className="panel-head">
          <span className="label">Describe change in English</span>
        </div>
        <div style={{ display: 'flex', gap: 8, marginBottom: 6 }}>
          <input
            className="sql"
            style={{ height: 'auto', flex: 1, padding: '8px 10px' }}
            value={intent}
            placeholder="add an index on orders.user_id"
            onChange={(e) => setIntent(e.target.value)}
          />
          <button className="btn" disabled={drafting || intent.trim() === ''} onClick={() => void draft()}>
            {drafting ? 'Drafting…' : 'Draft SQL →'}
          </button>
        </div>
        {draftMsg ? (
          <div className="note" style={{ marginBottom: 8 }}>
            {draftMsg}
          </div>
        ) : null}
```

- [ ] **Step 3: Typecheck + build**

Run: `pnpm --filter @terrabase-v2/desktop typecheck && pnpm --filter @terrabase-v2/desktop build`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/src/renderer/src/components/ProposeView.tsx
git commit -m "feat(desktop): NL-SQL 'describe in English' input on Propose"
```

---

## Task 15: Full verification + capability report

**Files:** none (verification only)

- [ ] **Step 1: Run the whole workspace test suite**

Run: `pnpm test`
Expected: all packages PASS; the mcp-server e2e and any DB-integration tests **skip** (no Docker) rather than fail.

- [ ] **Step 2: Typecheck + build everything**

Run: `pnpm -r typecheck && pnpm -r build`
Expected: PASS across all packages/apps.

- [ ] **Step 3: Optional real-Ollama smoke (only if Ollama is running)**

Run: `ollama list` — if `qwen2.5-coder:7b` is present, launch the desktop (`pnpm --filter @terrabase-v2/desktop dev`), open **Propose**, type an English intent, click **Draft SQL →**, and confirm SQL appears. If Ollama is absent, confirm the "AI unavailable" note appears instead. Record which case you observed.

- [ ] **Step 4: Produce the honest capability report**

Write the closing report covering, per the spec's §9:
- **Which DB each test ran against:** unit tests → no DB; e2e/apply → ephemeral testcontainers PG only (skipped here — no Docker), guarded by `ephemeralOnly`. Confirm NO test touched `TERRABASE_DATABASE_URL`/Supabase.
- **Skill connection-resolution behavior:** scoped to projects declaring `TERRABASE_DATABASE_URL`; `resolveTarget` resolves per-project (explicit dsn → project `.env` → `NO_TARGET`), never a global fallback.
- **Apply path status:** `[WRITTEN]` (e2e authored, auto-skips without Docker); **not `[PROVEN]`** in this environment. `planChange`/`draftMigration`/`resolveTarget`/`activity`/propose-logging → `[TESTED]`/`[PROVEN]` (unit).

- [ ] **Step 5: Final commit (if anything staged)**

```bash
git add -A
git commit -m "chore: intelligence-layer slice verification"
```

---

## Self-Review

**Spec coverage:**
- §4.1 activity log → Task 1/2. §4.2 planChange → Task 3. §4.3 resolveTarget → Task 4. §4.4 propose logging → Task 5/6/7. §4.5 skill → Task 9. §4.6 desktop NL-SQL + Activity view → Task 11–14. §6 test matrix incl. auto-skipping e2e → Task 8, Task 15. §7 model default 7b + degradation → Task 10 (env) + Task 6 (NoLlmError skip) + Task 11 (UI degrade). §2 constraints: ephemeral-only apply (Task 8 `ephemeralOnly`), no static-DSN routing (Task 4 + Task 9 scoping), request-context attribution (Task 6 `attributionFor`, not cwd), 7b recommended (Task 10). All covered.
- Deviation from spec, intentional: Activity view **polls** (Refresh/on-mount) instead of fs.watch live-tail, because the preload is invoke-only and no push channel exists — building one is out of the thin slice (noted in File Structure "Deferred").

**Placeholder scan:** No TBD/TODO; every code step contains complete code and exact run commands with expected output.

**Type consistency:** `ActivityRecord`/`ActivityProject` shape identical across core (Task 1), deps (Task 5), tool (Task 6), desktop (Task 11) and view (Task 13). `resolveTarget(ctx): Promise<ResolvedTarget>` used consistently (Task 4, 6). `draftSql(intent, pgVersion?, client?)` signature matches its IPC handler (Task 11/12) and test (Task 11). `planChange(client, args)` matches Task 3 definition and Task 6 call. `NoTargetError`/`'NO_TARGET'` added in Task 2 before first use in Task 4.
