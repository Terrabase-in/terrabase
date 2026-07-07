import { z } from 'zod';
import type { LlmClient } from './client.js';

/**
 * Shape of a drafted migration. `sql` is required; `rationale` is a short human
 * explanation. `.describe()` guides the local model toward useful output.
 *
 * ADVISORY ONLY: this SQL is a *draft*. It carries no safety guarantee and MUST
 * be parsed and re-analyzed by `@terrabase-v2/pg-safety` before any apply. The
 * deterministic rule engine — never this output — is the safety authority.
 */
export const DraftMigrationSchema = z.object({
  sql: z
    .string()
    .describe('One or more Postgres DDL statements implementing the intent, semicolon-terminated.'),
  rationale: z
    .string()
    .optional()
    .describe('A brief explanation of what the SQL does and any safety considerations to review.'),
});

export type DraftMigration = z.infer<typeof DraftMigrationSchema>;

export interface DraftMigrationArgs {
  /** Natural-language description of the desired schema change. */
  intent: string;
  /** Optional compact schema model to ground the draft. */
  schemaContext?: string;
  /** Optional target Postgres major version. */
  pgVersion?: number;
}

const SYSTEM_PROMPT = [
  'You are a senior Postgres migration author.',
  'Produce ONLY Postgres DDL/DML that implements the user intent.',
  'Prefer non-blocking, online-safe operations (e.g. CREATE INDEX CONCURRENTLY, add nullable',
  'columns then backfill, avoid rewriting large tables, avoid long-held locks).',
  'Do not include destructive statements unless the intent explicitly asks for them.',
  'This output is a DRAFT: it is re-analyzed by a deterministic safety engine before any apply,',
  'so do not assert that it is safe — just implement the intent as cleanly as you can.',
  'Return a JSON object matching the schema — no prose, no markdown fences.',
].join(' ');

function buildPrompt(args: DraftMigrationArgs): string {
  const parts = [`Intent: ${args.intent}`];
  if (args.pgVersion !== undefined) parts.push(`Target Postgres major version: ${args.pgVersion}.`);
  if (args.schemaContext !== undefined) {
    parts.push(`Current schema context:\n${args.schemaContext}`);
  }
  parts.push('Draft the migration SQL now.');
  return parts.join('\n\n');
}

/**
 * Draft migration SQL from natural-language intent using the advisory LLM.
 *
 * The result is a DRAFT only. Callers MUST re-parse and re-analyze it with the
 * deterministic safety engine before proposing or applying it — the LLM is
 * never the safety authority.
 */
export function draftMigration(
  client: LlmClient,
  args: DraftMigrationArgs,
): Promise<DraftMigration> {
  return client.generateStructured(DraftMigrationSchema, {
    system: SYSTEM_PROMPT,
    prompt: buildPrompt(args),
  });
}
