import { z } from 'zod';
import { TerrabaseError } from '@terrabase-v2/core';

/**
 * One node of an `EXPLAIN (FORMAT JSON)` plan tree. Only the fields the advisor
 * actually reads are typed; the recursive `Plans` holds children. Real plans
 * carry many more keys, so the schema is lenient (see {@link PlanNodeSchema}).
 */
export interface PlanNode {
  'Node Type': string;
  'Total Cost': number;
  'Plan Rows': number;
  'Startup Cost'?: number;
  'Actual Rows'?: number;
  'Actual Total Time'?: number;
  'Relation Name'?: string;
  'Index Name'?: string;
  'Sort Method'?: string;
  'Sort Space Type'?: string;
  'Sort Space Used'?: number;
  Plans?: PlanNode[];
  [key: string]: unknown;
}

/** The root of a parsed plan tree (an alias for the root {@link PlanNode}). */
export type PlanTree = PlanNode;

/**
 * Lenient, recursive schema for an `EXPLAIN (FORMAT JSON)` plan node. Uses
 * `z.looseObject` so the many keys a real plan carries (`Sort Key`, `Alias`,
 * `Shared Hit Blocks`, …) survive validation untouched, and `z.lazy` for the
 * self-referential `Plans` array.
 */
export const PlanNodeSchema: z.ZodType<PlanNode> = z.lazy(() =>
  z.looseObject({
    'Node Type': z.string(),
    'Total Cost': z.number(),
    'Plan Rows': z.number(),
    'Startup Cost': z.number().optional(),
    'Actual Rows': z.number().optional(),
    'Actual Total Time': z.number().optional(),
    'Relation Name': z.string().optional(),
    'Index Name': z.string().optional(),
    'Sort Method': z.string().optional(),
    'Sort Space Type': z.string().optional(),
    'Sort Space Used': z.number().optional(),
    Plans: z.array(PlanNodeSchema).optional(),
  }),
) as z.ZodType<PlanNode>;

/** The array `EXPLAIN (FORMAT JSON)` actually returns: `[{ Plan, ... }]`. */
const ExplainRootSchema = z.looseObject({ Plan: PlanNodeSchema });

function unwrap(input: unknown): unknown {
  // node-pg hands the `json` QUERY PLAN column back parsed, but a raw string is
  // possible too (e.g. FORMAT TEXT captured verbatim) — accept both.
  let value = input;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      throw new TerrabaseError('VALIDATION_ERROR', 'EXPLAIN output is not valid JSON');
    }
  }
  // Canonical form is a one-element array of `{ Plan, ... }`.
  if (Array.isArray(value)) value = value[0];
  if (value !== null && typeof value === 'object' && 'Plan' in value) {
    return (value as { Plan: unknown }).Plan;
  }
  return value;
}

/**
 * Validate and normalise `EXPLAIN (FORMAT JSON)` output into a {@link PlanTree}.
 * Accepts the canonical one-element array, a bare `{ Plan }` object, a bare plan
 * node, or a JSON string of any of those. Throws
 * `TerrabaseError('VALIDATION_ERROR')` on anything that is not a well-formed plan.
 */
export function parseExplain(input: unknown): PlanTree {
  const node = unwrap(input);
  const result = PlanNodeSchema.safeParse(node);
  if (!result.success) {
    throw new TerrabaseError('VALIDATION_ERROR', 'Malformed EXPLAIN plan', {
      issues: result.error.issues,
    });
  }
  return result.data;
}

export { ExplainRootSchema };
