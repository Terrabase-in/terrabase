import type { Diagnostic, Severity } from '@terrabase-v2/core';
import { analyze, type AnalyzeOptions } from '../src/analyze.js';

export async function diagnose(sql: string, opts?: AnalyzeOptions): Promise<Diagnostic[]> {
  return (await analyze(sql, opts)).diagnostics;
}

export async function ruleIds(sql: string, opts?: AnalyzeOptions): Promise<string[]> {
  return (await diagnose(sql, opts)).map((d) => d.ruleId);
}

/** The first diagnostic emitted by `ruleId` for `sql`, or undefined. */
export async function findDiag(
  sql: string,
  ruleId: string,
  opts?: AnalyzeOptions,
): Promise<Diagnostic | undefined> {
  return (await diagnose(sql, opts)).find((d) => d.ruleId === ruleId);
}

/** Assert a rule fires with the given severity and a non-empty suggestion; return the diagnostic. */
export async function expectRule(
  sql: string,
  ruleId: string,
  severity: Severity,
  opts?: AnalyzeOptions,
): Promise<Diagnostic> {
  const diag = await findDiag(sql, ruleId, opts);
  if (diag === undefined) throw new Error(`expected rule ${ruleId} to fire for: ${sql}`);
  if (diag.severity !== severity) {
    throw new Error(`expected ${ruleId} severity ${severity}, got ${diag.severity}`);
  }
  if (typeof diag.suggestion !== 'string' || diag.suggestion.length === 0) {
    throw new Error(`expected ${ruleId} to carry a non-empty suggestion`);
  }
  return diag;
}
