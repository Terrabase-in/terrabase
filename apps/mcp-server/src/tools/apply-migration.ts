import { z } from 'zod';
import { NoDatabaseError, ReadOnlyError, TerrabaseError, SafetyReportSchema } from '@terrabase-v2/core';
import {
  applyMigration,
  computeChecksum,
  LedgerStatusSchema,
  VerdictSchema,
  type LedgerRow,
} from '@terrabase-v2/pg-migrate';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ToolDeps } from '../deps.js';
import { toToolError, toolSuccess } from '../errors.js';

const inputObject = z.object({
  proposalId: z.string().min(1).describe('The id returned by propose_migration.'),
  approvalToken: z
    .string()
    .min(1)
    .describe('The per-proposal approval token returned by propose_migration.'),
  force: z
    .boolean()
    .optional()
    .describe('Required (with a token) to override a block-severity verdict. Default false.'),
});

export const applyMigrationInputShape = inputObject.shape;
export type ApplyMigrationInput = z.infer<typeof inputObject>;

export const applyMigrationOutputShape = {
  ledgerId: z.string(),
  proposalId: z.string(),
  status: LedgerStatusSchema,
  verdict: VerdictSchema,
  checksum: z.string(),
  sql: z.string(),
  report: SafetyReportSchema,
  approvedBy: z.string().nullable(),
  proposedAt: z.string(),
  appliedAt: z.string().nullable(),
  error: z.string().nullable(),
};

/** Map a persisted ledger row to JSON-safe structured content (Dates → ISO strings). */
function ledgerToStructured(row: LedgerRow): Record<string, unknown> {
  return {
    ledgerId: row.id,
    proposalId: row.proposal_id,
    status: row.status,
    verdict: row.verdict,
    checksum: row.checksum,
    sql: row.migration_sql,
    report: row.safety_report,
    approvedBy: row.approved_by,
    proposedAt: row.proposed_at.toISOString(),
    appliedAt: row.applied_at ? row.applied_at.toISOString() : null,
    error: row.error,
  };
}

/**
 * `apply_migration` — apply a previously-proposed migration. Looks up the
 * proposal (`PROPOSAL_NOT_FOUND` if absent), verifies its SQL still matches the
 * recorded checksum (`PROPOSAL_MODIFIED`), then delegates to `applyMigration`,
 * which runs the approval gate against the STORED report — the safety authority.
 *
 * The stored per-proposal token is passed as `expectedToken`, so the caller's
 * `approvalToken` must match the exact proposal it approves; a token minted for
 * another proposal cannot be replayed. Read-only servers refuse outright.
 * On refusal (read-only / blocked / missing-or-wrong token / checksum mismatch)
 * nothing is written to the database.
 */
export async function applyMigrationTool(
  input: ApplyMigrationInput,
  deps: ToolDeps,
): Promise<CallToolResult> {
  try {
    const stored = deps.proposals.get(input.proposalId);
    if (!stored) {
      throw new TerrabaseError(
        'PROPOSAL_NOT_FOUND',
        `No proposal found for id "${input.proposalId}". Run propose_migration first.`,
      );
    }
    if (computeChecksum(stored.sql) !== stored.checksum) {
      throw new TerrabaseError(
        'PROPOSAL_MODIFIED',
        'The stored proposal SQL no longer matches its checksum; re-propose before applying.',
      );
    }
    if (deps.config.readOnly) throw new ReadOnlyError();
    if (!deps.executor) throw new NoDatabaseError();

    const row = await applyMigration(deps.executor, {
      proposalId: input.proposalId,
      sql: stored.sql,
      expectedChecksum: stored.checksum,
      report: stored.report,
      force: input.force ?? false,
      approvalToken: input.approvalToken,
      expectedToken: stored.approvalToken,
      lockTimeoutMs: deps.config.lockTimeoutMs,
      statementTimeoutMs: deps.config.statementTimeoutMs,
      readOnly: deps.config.readOnly,
    });

    const text = `Migration ${row.status} (proposal ${row.proposal_id}, verdict ${row.verdict}).`;
    return toolSuccess(text, ledgerToStructured(row));
  } catch (err) {
    return toToolError(err);
  }
}
