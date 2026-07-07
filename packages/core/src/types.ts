import { z } from 'zod';

/**
 * Severity of a safety diagnostic.
 * - `block`: destructive / data-loss; refused unless force-approved.
 * - `warn`: locking / rewrite hazard; requires an approval token.
 * - `info`: hygiene / best-practice; advisory only.
 */
export const SeveritySchema = z.enum(['block', 'warn', 'info']);
export type Severity = z.infer<typeof SeveritySchema>;

/** Ordering used to compute the worst severity across diagnostics. */
export const SEVERITY_RANK: Record<Severity, number> = { info: 0, warn: 1, block: 2 };

/** A single finding from the deterministic rule engine. */
export const DiagnosticSchema = z.object({
  /** Stable rule identifier, e.g. `ban-drop-column`. */
  ruleId: z.string(),
  severity: SeveritySchema,
  /** Short human title of the rule. */
  title: z.string(),
  /** What is wrong with this specific statement. */
  message: z.string(),
  /** 0-based index of the offending statement within the migration. */
  statementIndex: z.number().int().nonnegative(),
  /** Concrete safe-rewrite guidance, when one exists. */
  suggestion: z.string().optional(),
});
export type Diagnostic = z.infer<typeof DiagnosticSchema>;

/** The aggregate verdict for a proposed migration. */
export const SafetyReportSchema = z.object({
  /** True when there are no `block`-severity diagnostics. */
  ok: z.boolean(),
  /** Worst severity across all diagnostics, or `ok` when there are none. */
  verdict: z.union([SeveritySchema, z.literal('ok')]),
  diagnostics: z.array(DiagnosticSchema),
  /** Number of statements analyzed. */
  statementCount: z.number().int().nonnegative(),
});
export type SafetyReport = z.infer<typeof SafetyReportSchema>;

/** Compute the aggregate verdict/ok flag from a list of diagnostics. */
export function summarize(diagnostics: Diagnostic[], statementCount: number): SafetyReport {
  let worst: Severity | undefined;
  for (const d of diagnostics) {
    if (worst === undefined || SEVERITY_RANK[d.severity] > SEVERITY_RANK[worst]) {
      worst = d.severity;
    }
  }
  return {
    ok: worst !== 'block',
    verdict: worst ?? 'ok',
    diagnostics,
    statementCount,
  };
}
