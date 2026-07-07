import { z } from 'zod';
import {
  SafetyReportSchema,
  SeveritySchema,
  TerrabaseError,
  type SafetyReport,
} from '@terrabase-v2/core';
import type { SqlExecutor } from './executor.js';

/** Append-only audit ledger table name. */
export const LEDGER_TABLE = 'terrabase_migrations';

/** Lifecycle of a ledger row. Append-only by convention: only status/applied_at/error advance. */
export const LedgerStatusSchema = z.enum(['proposed', 'applied', 'failed']);
export type LedgerStatus = z.infer<typeof LedgerStatusSchema>;

/** A stored verdict: a severity, or the sentinel `ok` when there were no diagnostics. */
export const VerdictSchema = z.union([SeveritySchema, z.literal('ok')]);

/** Shape of a persisted ledger row (as returned by `RETURNING *`). */
export const LedgerRowSchema = z.object({
  id: z.string(),
  proposal_id: z.string(),
  migration_sql: z.string(),
  safety_report: SafetyReportSchema,
  checksum: z.string(),
  verdict: VerdictSchema,
  status: LedgerStatusSchema,
  proposed_at: z.date(),
  approved_by: z.string().nullable(),
  applied_at: z.date().nullable(),
  error: z.string().nullable(),
});
export type LedgerRow = z.infer<typeof LedgerRowSchema>;

/**
 * Columns written by an INSERT, in order. `proposed_at` is DB-defaulted and thus
 * excluded. Kept as the single source of truth for both the INSERT and tests.
 */
export const LEDGER_INSERT_COLUMNS = [
  'id',
  'proposal_id',
  'migration_sql',
  'safety_report',
  'checksum',
  'verdict',
  'status',
  'approved_by',
  'applied_at',
  'error',
] as const;

/** Field values for a new ledger row (before DB defaults like `proposed_at`). */
export interface NewLedgerRow {
  id: string;
  proposalId: string;
  sql: string;
  report: SafetyReport;
  checksum: string;
  verdict: string;
  status: LedgerStatus;
  approvedBy: string | null;
  appliedAt: Date | null;
  error: string | null;
}

/** `CREATE TABLE IF NOT EXISTS` (+ proposal_id index) for the ledger. Idempotent. */
export function ledgerDDL(): string {
  return `CREATE TABLE IF NOT EXISTS ${LEDGER_TABLE} (
  id            uuid PRIMARY KEY,
  proposal_id   text NOT NULL,
  migration_sql text NOT NULL,
  safety_report jsonb NOT NULL,
  checksum      text NOT NULL,
  verdict       text NOT NULL,
  status        text NOT NULL CHECK (status IN ('proposed', 'applied', 'failed')),
  proposed_at   timestamptz NOT NULL DEFAULT now(),
  approved_by   text,
  applied_at    timestamptz,
  error         text
);
CREATE INDEX IF NOT EXISTS ${LEDGER_TABLE}_proposal_id_idx ON ${LEDGER_TABLE} (proposal_id);`;
}

/** Create the ledger table if it does not already exist. */
export async function initLedger(exec: SqlExecutor): Promise<void> {
  await exec.query(ledgerDDL());
}

/** The parameterized INSERT statement (with `RETURNING *`) for a ledger row. */
export function ledgerInsertSql(): string {
  const cols = LEDGER_INSERT_COLUMNS.join(', ');
  const placeholders = LEDGER_INSERT_COLUMNS.map((_, i) => `$${i + 1}`).join(', ');
  return `INSERT INTO ${LEDGER_TABLE} (${cols}) VALUES (${placeholders}) RETURNING *`;
}

/** Append a ledger row and return the persisted, validated result. */
export async function insertLedgerRow(exec: SqlExecutor, row: NewLedgerRow): Promise<LedgerRow> {
  const params: unknown[] = [
    row.id,
    row.proposalId,
    row.sql,
    row.report,
    row.checksum,
    row.verdict,
    row.status,
    row.approvedBy,
    row.appliedAt,
    row.error,
  ];
  const result = await exec.query(ledgerInsertSql(), params);
  const first = result.rows[0];
  if (first === undefined) {
    throw new TerrabaseError('VALIDATION_ERROR', 'Ledger insert returned no row.');
  }
  return LedgerRowSchema.parse(first);
}
