import { z } from 'zod';
import { NoDatabaseError } from '@terrabase-v2/core';
import { parseExplain, analyzePlan } from '@terrabase-v2/pg-advisor';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ToolDeps } from '../deps.js';
import { toToolError, toolSuccess } from '../errors.js';

const inputObject = z.object({
  sql: z.string().min(1).describe('The SQL statement to EXPLAIN.'),
  analyze: z
    .boolean()
    .optional()
    .describe(
      'When true, actually EXECUTE the query (EXPLAIN ANALYZE) for real timings. ' +
        'Executed inside a rolled-back transaction so writes never persist. Default false.',
    ),
});

export const explainQueryInputShape = inputObject.shape;
export type ExplainQueryInput = z.infer<typeof inputObject>;

const planProblemSchema = z.object({
  nodeType: z.string(),
  relation: z.string().optional(),
  message: z.string(),
  suggestion: z.string(),
});

export const explainQueryOutputShape = {
  plan: z.looseObject({ 'Node Type': z.string(), 'Total Cost': z.number() }),
  problems: z.array(planProblemSchema),
};

/**
 * `explain_query` — run `EXPLAIN (FORMAT JSON[, ANALYZE, BUFFERS])`, parse the
 * plan tree and flag heuristic problems (large seq scans, row mis-estimates,
 * on-disk sorts, costly nested loops). `analyze:true` executes the statement, so
 * it is run inside a `BEGIN … ROLLBACK` guard: any write side effects are
 * executed for timing but rolled back, never committed. No DB → `NoDatabaseError`.
 */
export async function explainQueryTool(
  input: ExplainQueryInput,
  deps: ToolDeps,
): Promise<CallToolResult> {
  try {
    const { runner } = deps;
    if (!runner) throw new NoDatabaseError();

    const wantAnalyze = input.analyze ?? false;
    const explainSql = `EXPLAIN (FORMAT JSON${wantAnalyze ? ', ANALYZE, BUFFERS' : ''}) ${input.sql}`;

    let rows: unknown[];
    if (wantAnalyze) {
      await runner('BEGIN');
      try {
        ({ rows } = await runner(explainSql));
      } finally {
        await runner('ROLLBACK');
      }
    } else {
      ({ rows } = await runner(explainSql));
    }

    const first = rows[0];
    const planValue =
      first && typeof first === 'object' && 'QUERY PLAN' in first
        ? (first as Record<string, unknown>)['QUERY PLAN']
        : first;
    const plan = parseExplain(planValue);
    const problems = analyzePlan(plan);

    const text =
      problems.length === 0
        ? 'Plan parsed; no heuristic problems flagged.'
        : `Plan parsed; ${problems.length} problem(s) flagged.`;
    return toolSuccess(text, { plan, problems });
  } catch (err) {
    return toToolError(err);
  }
}
