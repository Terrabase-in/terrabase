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
