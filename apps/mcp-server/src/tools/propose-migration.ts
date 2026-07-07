import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { NoLlmError, TerrabaseError, SafetyReportSchema } from '@terrabase-v2/core';
import { analyze } from '@terrabase-v2/pg-safety';
import { computeChecksum } from '@terrabase-v2/pg-migrate';
import { draftMigration } from '@terrabase-v2/llm';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ToolDeps } from '../deps.js';
import { toToolError, toolSuccess } from '../errors.js';
import { basename } from 'node:path';
import {
  redactDsn,
  targetIdFromDsn,
  type ActivityProject,
  type SafetyReport,
} from '@terrabase-v2/core';
import { planChange, type PlanChange } from '@terrabase-v2/llm';
import { resolveTarget } from '../target.js';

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
  projectPath: z
    .string()
    .optional()
    .describe('Absolute path of the calling project, used to attribute activity and resolve its target.'),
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
/** Deterministic one-line summary from the report, used when no LLM plan exists. */
function ruleSummary(report: SafetyReport): string {
  if (report.verdict === 'ok') {
    return `${report.statementCount} statement(s), no safety findings.`;
  }
  return `${report.statementCount} statement(s), verdict ${report.verdict}, ${report.diagnostics.length} finding(s).`;
}

/** Best-effort project attribution from the calling project's declared target. */
async function attributionFor(projectPath: string | undefined): Promise<ActivityProject> {
  if (!projectPath) return { path: '(unknown)', name: '(unknown)', targetId: '(none)' };
  try {
    const { dsn } = await resolveTarget({ projectPath });
    return { path: projectPath, name: basename(projectPath), targetId: targetIdFromDsn(dsn) };
  } catch {
    return { path: projectPath, name: basename(projectPath), targetId: '(none)' };
  }
}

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

    // --- intelligence layer: advisory plan (skipped cleanly if Ollama down) ---
    let plan: PlanChange | undefined;
    if (deps.llm) {
      try {
        plan = await planChange(deps.llm, {
          ...(hasSql ? { sql } : { intent: input.intent as string }),
          pgVersion: deps.config.pgVersion,
          diagnostics: report.diagnostics,
        });
      } catch (err) {
        if (!(err instanceof NoLlmError)) throw err;
        // Ollama unreachable → advisory plan skipped; fall through to rule summary.
      }
    }
    const summary = plan?.summary ?? ruleSummary(report);

    if (deps.activity) {
      try {
        const project = await attributionFor(input.projectPath);
        await deps.activity({
          id: proposalId,
          ts: deps.now ? deps.now() : new Date().toISOString(),
          source: 'claude-code',
          project,
          tool: 'propose_migration',
          ...(input.intent !== undefined ? { intent: input.intent } : {}),
          verdict: report.verdict,
          summary,
          bestPractices: plan?.bestPractices ?? [],
          changes: { sql, diagnostics: report.diagnostics },
          status: 'proposed',
        });
      } catch (logErr) {
        // A best-effort audit log must never fail an already-successful proposal.
        console.error(
          '[terrabase] failed to record activity:',
          redactDsn(logErr instanceof Error ? logErr.message : String(logErr)),
        );
      }
    }

    const text =
      `Proposed ${proposalId}: verdict=${report.verdict}, ${report.statementCount} statement(s), ` +
      `${report.diagnostics.length} diagnostic(s). ${plan ? 'Plan: ' : ''}${summary} ` +
      `Review the report, then call apply_migration with this proposalId and approvalToken.`;
    return toolSuccess(text, { proposalId, sql, report, approvalToken });
  } catch (err) {
    return toToolError(err);
  }
}
