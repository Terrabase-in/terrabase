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
    bestPractices: r.bestPractices.map(redactDsn),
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
