import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { NoLlmError, TerrabaseError, SafetyReportSchema } from '@terrabase-v2/core';
import { analyze } from '@terrabase-v2/pg-safety';
import { computeChecksum } from '@terrabase-v2/pg-migrate';
import { draftMigration } from '@terrabase-v2/llm';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ToolDeps } from '../deps.js';
import { toToolError, toolSuccess } from '../errors.js';

const inputObject = z.object({
  intent: z
    .string()
    .min(1)
    .optional()
    .describe('Natural-language description of the desired schema change (the LLM drafts SQL).'),
  sql: z
    .string()
    .optional()
    .describe('Raw migration SQL to analyze directly (bypasses the LLM). Exactly one of intent|sql.'),
  targetTables: z.array(z.string().min(1)).optional().describe('Optional target tables, for context.'),
});

export const proposeMigrationInputShape = inputObject.shape;
export type ProposeMigrationInput = z.infer<typeof inputObject>;

export const proposeMigrationOutputShape = {
  proposalId: z.string(),
  sql: z.string(),
  report: SafetyReportSchema,
  /** Per-proposal token the caller must present to `apply_migration`. */
  approvalToken: z.string(),
};

/**
 * `propose_migration` — draft SQL from `intent` via the advisory LLM (or take
 * `sql` directly), then run the deterministic rule engine over every statement.
 * Stores the proposal (sql, report, checksum, a freshly-minted per-proposal
 * approval token) and returns `{ proposalId, sql, report, approvalToken }`.
 * **Applies nothing.** The rule engine — never the LLM — is the safety authority.
 *
 * Degradation: `intent` with no LLM → `NoLlmError` (pass `sql` instead);
 * empty/invalid `sql` → `PARSE_ERROR`; both/neither of intent|sql → validation error.
 */
export async function proposeMigrationTool(
  input: ProposeMigrationInput,
  deps: ToolDeps,
): Promise<CallToolResult> {
  try {
    const hasIntent = input.intent !== undefined;
    const hasSql = input.sql !== undefined;
    if (hasIntent === hasSql) {
      throw new TerrabaseError(
        'VALIDATION_ERROR',
        'Provide exactly one of `intent` or `sql`.',
      );
    }

    let sql: string;
    if (hasSql) {
      sql = input.sql as string;
    } else {
      if (!deps.llm) throw new NoLlmError();
      const draft = await draftMigration(deps.llm, {
        intent: input.intent as string,
        pgVersion: deps.config.pgVersion,
      });
      sql = draft.sql;
    }

    // analyze() throws ParseError on empty/invalid SQL — surfaced as PARSE_ERROR.
    const report = await analyze(sql, {
      pgVersion: deps.config.pgVersion,
      inTransaction: false,
    });

    const proposalId = randomUUID();
    const approvalToken = randomUUID();
    const checksum = computeChecksum(sql);
    deps.proposals.put(proposalId, {
      sql,
      report,
      checksum,
      approvalToken,
      pgVersion: deps.config.pgVersion,
    });

    const text =
      `Proposed ${proposalId}: verdict=${report.verdict}, ${report.statementCount} statement(s), ` +
      `${report.diagnostics.length} diagnostic(s). Review the report, then call apply_migration ` +
      `with this proposalId and approvalToken.`;
    return toolSuccess(text, { proposalId, sql, report, approvalToken });
  } catch (err) {
    return toToolError(err);
  }
}
