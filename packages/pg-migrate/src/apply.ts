import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  SafetyReportSchema,
  TerrabaseError,
  redactDsn,
  type SafetyReport,
} from '@terrabase-v2/core';
import type { SqlExecutor } from './executor.js';
import { computeChecksum } from './checksum.js';
import { gate } from './gate.js';
import { splitStatements } from './statements.js';
import { insertLedgerRow, type LedgerRow, type NewLedgerRow } from './ledger.js';

/** Arguments to {@link applyMigration}. */
export interface ApplyMigrationArgs {
  /** Signed proposal id being applied. */
  proposalId: string;
  /** The full (possibly multi-statement) migration SQL. */
  sql: string;
  /** Checksum recorded at propose time; apply refuses on mismatch. */
  expectedChecksum: string;
  /** Stored safety report — the authority for the approval gate. */
  report: SafetyReport;
  /** Force-override a `block` verdict (still needs an approval token). */
  force: boolean;
  /** Approval token proving explicit sign-off. */
  approvalToken?: string;
  /**
   * The token this proposal expects. When set, `approvalToken` must equal it
   * (not just be present), binding the approval to this proposal so a token
   * issued for another proposal cannot be replayed. The orchestrator SHOULD
   * pass a per-proposal token.
   */
  expectedToken?: string;
  /** Who approved, recorded on the ledger row. */
  approvedBy?: string;
  /** `SET LOCAL lock_timeout` for the apply transaction, in milliseconds. */
  lockTimeoutMs: number;
  /** `SET LOCAL statement_timeout` for the apply transaction, in milliseconds. */
  statementTimeoutMs: number;
  /** Analysis-only deployment; apply is refused outright. */
  readOnly: boolean;
}

const ApplyArgsSchema = z.object({
  proposalId: z.string().min(1),
  sql: z.string().min(1),
  expectedChecksum: z.string().min(1),
  report: SafetyReportSchema,
  force: z.boolean(),
  approvalToken: z.string().optional(),
  expectedToken: z.string().optional(),
  approvedBy: z.string().optional(),
  // Must be positive: Postgres treats `SET LOCAL ... = '0ms'` as "no limit", so a
  // 0 (or negative) value would silently DISABLE the safety timeout, not tighten it.
  lockTimeoutMs: z
    .number()
    .int()
    .positive({ error: 'lockTimeoutMs must be a positive integer of milliseconds (0 disables the timeout in Postgres).' }),
  statementTimeoutMs: z
    .number()
    .int()
    .positive({ error: 'statementTimeoutMs must be a positive integer of milliseconds (0 disables the timeout in Postgres).' }),
  readOnly: z.boolean(),
});

/**
 * Raised when the migration statements themselves fail. Carries a redacted
 * message and the safe SQLSTATE only — never the raw driver error (which could
 * embed a DSN or secret).
 */
export class MigrationApplyError extends Error {
  readonly code = 'MIGRATION_APPLY_FAILED' as const;
  readonly sqlState: string | undefined;
  constructor(message: string, sqlState?: string) {
    super(message);
    this.name = 'MigrationApplyError';
    this.sqlState = sqlState;
  }
}

/**
 * Apply a proposed migration transactionally (design §6):
 *   1. verify the SQL still matches `expectedChecksum` (else `PROPOSAL_MODIFIED`)
 *   2. gate on the stored verdict (read-only / block / warn / approval)
 *   3. BEGIN → `SET LOCAL lock_timeout`/`statement_timeout` → each statement → COMMIT
 *   4. append an `applied` ledger row and return it
 * On any statement error: ROLLBACK, append a `failed` ledger row with a redacted
 * error, and throw a {@link MigrationApplyError}. Checksum/gate refusals happen
 * before any query is issued, so they leave no trace in the ledger.
 */
export async function applyMigration(
  exec: SqlExecutor,
  rawArgs: ApplyMigrationArgs,
): Promise<LedgerRow> {
  const args = ApplyArgsSchema.parse(rawArgs);

  if (computeChecksum(args.sql) !== args.expectedChecksum) {
    throw new TerrabaseError(
      'PROPOSAL_MODIFIED',
      'The proposal SQL no longer matches its recorded checksum; re-propose before applying.',
    );
  }

  gate(args.report, {
    force: args.force,
    readOnly: args.readOnly,
    ...(args.approvalToken !== undefined ? { approvalToken: args.approvalToken } : {}),
    ...(args.expectedToken !== undefined ? { expectedToken: args.expectedToken } : {}),
  });

  const statements = await splitStatements(args.sql);
  if (statements.length === 0) {
    throw new TerrabaseError(
      'VALIDATION_ERROR',
      'Migration contains no executable statements.',
    );
  }

  const base: Omit<NewLedgerRow, 'status' | 'appliedAt' | 'error'> = {
    id: randomUUID(),
    proposalId: args.proposalId,
    sql: args.sql,
    report: args.report,
    checksum: args.expectedChecksum,
    verdict: args.report.verdict,
    approvedBy: args.approvedBy ?? null,
  };

  let appliedRow: LedgerRow;
  try {
    await exec.query('BEGIN');
    await exec.query(`SET LOCAL lock_timeout = '${args.lockTimeoutMs}ms'`);
    await exec.query(`SET LOCAL statement_timeout = '${args.statementTimeoutMs}ms'`);
    for (const stmt of statements) {
      await exec.query(stmt);
    }
    // Write the `applied` audit row INSIDE the transaction so the migration and
    // its ledger row commit atomically — a crash between COMMIT and a
    // post-commit insert would otherwise apply the migration with no audit row.
    appliedRow = await insertLedgerRow(exec, {
      ...base,
      status: 'applied',
      appliedAt: new Date(),
      error: null,
    });
    await exec.query('COMMIT');
  } catch (err) {
    await rollbackQuietly(exec);
    const message = redactDsn(err instanceof Error ? err.message : String(err));
    // The `failed` row is written OUTSIDE the transaction: the aborted txn can't
    // commit anything, so it goes in a fresh implicit transaction after ROLLBACK.
    await recordFailureQuietly(exec, { ...base, status: 'failed', appliedAt: null, error: message });
    throw new MigrationApplyError(message, sqlStateOf(err));
  }

  return appliedRow;
}

async function rollbackQuietly(exec: SqlExecutor): Promise<void> {
  try {
    await exec.query('ROLLBACK');
  } catch {
    // The transaction may already be aborted; the original error still propagates.
  }
}

async function recordFailureQuietly(exec: SqlExecutor, row: NewLedgerRow): Promise<void> {
  try {
    await insertLedgerRow(exec, row);
  } catch {
    // Best-effort audit; never mask the original failure with a ledger error.
  }
}

function sqlStateOf(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'code' in err) {
    const code = (err as { code: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return undefined;
}
