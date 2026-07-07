import { parseStatements, type ParsedStatement } from '@terrabase-v2/pg-ast';
import { summarize, DEFAULT_PG_VERSION, type Diagnostic, type SafetyReport } from '@terrabase-v2/core';
import { RULES } from './registry.js';
import { transactionKind, type RuleContext } from './context.js';

export interface AnalyzeOptions {
  pgVersion?: number;
  /** Whether the migration is applied inside a transaction (default true, as most runners do). */
  inTransaction?: boolean;
}

/** Parse `sql` and run the full rule set over every statement, returning a `SafetyReport`. */
export async function analyze(sql: string, opts?: AnalyzeOptions): Promise<SafetyReport> {
  const statements = await parseStatements(sql);
  return analyzeStatements(statements, opts);
}

/** Run the full rule set over already-parsed statements (the synchronous core of `analyze`). */
export function analyzeStatements(
  statements: readonly ParsedStatement[],
  opts?: AnalyzeOptions,
): SafetyReport {
  const pgVersion = opts?.pgVersion ?? DEFAULT_PG_VERSION;
  const baseInTx = opts?.inTransaction ?? true;
  const inTxFlags = computeInTransaction(statements, baseInTx);

  const diagnostics: Diagnostic[] = [];
  statements.forEach((stmt, index) => {
    const ctx: RuleContext = {
      node: stmt.node,
      sql: stmt.sql,
      statementIndex: index,
      pgVersion,
      inTransaction: inTxFlags[index] ?? baseInTx,
      statements,
    };
    for (const rule of RULES) {
      diagnostics.push(...rule.check(ctx));
    }
  });

  return summarize(diagnostics, statements.length);
}

/** Per-statement transaction state: base flag, flipped by explicit BEGIN/COMMIT/ROLLBACK. */
function computeInTransaction(statements: readonly ParsedStatement[], baseInTx: boolean): boolean[] {
  const flags: boolean[] = [];
  let open = baseInTx;
  for (const stmt of statements) {
    flags.push(open);
    const kind = transactionKind(stmt.node);
    if (kind === 'TRANS_STMT_BEGIN' || kind === 'TRANS_STMT_START') open = true;
    else if (kind === 'TRANS_STMT_COMMIT' || kind === 'TRANS_STMT_ROLLBACK') open = false;
  }
  return flags;
}
