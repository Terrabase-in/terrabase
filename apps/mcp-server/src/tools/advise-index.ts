import { z } from 'zod';
import { adviseIndex, extractCandidates } from '@terrabase-v2/pg-advisor';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ToolDeps } from '../deps.js';
import { toToolError, toolSuccess } from '../errors.js';

const inputObject = z.object({
  sql: z.string().min(1).describe('The query to advise indexes for.'),
});

export const adviseIndexInputShape = inputObject.shape;
export type AdviseIndexInput = z.infer<typeof inputObject>;

const recommendationSchema = z.object({
  kind: z.enum(['create-index', 'missing-fk-index', 'drop-unused-index', 'drop-duplicate-index']),
  table: z.string(),
  columns: z.array(z.string()),
  ddl: z.string(),
  rationale: z.string(),
  tier: z.union([z.literal(1), z.literal(2)]),
  index: z.string().optional(),
  estimatedCostBefore: z.number().optional(),
  estimatedCostAfter: z.number().optional(),
});

const candidateSchema = z.object({
  table: z.string().optional(),
  column: z.string(),
});

export const adviseIndexOutputShape = {
  recommendations: z.array(recommendationSchema),
  candidates: z.array(candidateSchema),
};

/**
 * `advise_index` — recommend indexes for a query. With HypoPG present (Tier-2)
 * it simulates hypothetical indexes and keeps those the planner adopts that
 * lower cost; without it, degrades to Tier-1 catalog heuristics (missing FK,
 * unused/duplicate indexes). Also returns the candidate columns extracted from
 * the query's filter/order clauses. No DB → `NoDatabaseError`.
 */
export async function adviseIndexTool(
  input: AdviseIndexInput,
  deps: ToolDeps,
): Promise<CallToolResult> {
  try {
    // adviseIndex throws NoDatabaseError when no runner is available.
    const recommendations = await adviseIndex(deps.runner, input.sql);
    const candidates = await extractCandidates(input.sql);
    const text = `${recommendations.length} recommendation(s); ${candidates.length} candidate column(s).`;
    return toolSuccess(text, { recommendations, candidates });
  } catch (err) {
    return toToolError(err);
  }
}
