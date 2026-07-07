import { timingSafeEqual } from 'node:crypto';
import { ReadOnlyError, TerrabaseError, type SafetyReport } from '@terrabase-v2/core';

/** Inputs to the approval gate (design §6). */
export interface GateOptions {
  /** Force-override a `block` verdict. Meaningless without an approval token. */
  force: boolean;
  /** Opaque approval token proving explicit sign-off. */
  approvalToken?: string | undefined;
  /**
   * The token this specific proposal expects. When provided, `approvalToken`
   * must equal it (constant-time compare) — not merely be present — so a token
   * issued for one proposal (e.g. a benign `warn`) cannot be replayed to force
   * an unrelated `block`. When undefined, the gate falls back to presence-only
   * approval. The orchestrator SHOULD pass a per-proposal token.
   */
  expectedToken?: string | undefined;
  /** Server is analysis-only; apply is refused outright. */
  readOnly: boolean;
}

/**
 * Constant-time equality for two secrets. Buffers of unequal length can never be
 * equal (and `timingSafeEqual` throws on length mismatch), so treat that as a
 * mismatch without leaking the length via a thrown error.
 */
function tokensEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * Pure approval gate. Throws on refusal, returns `void` when the migration may
 * proceed. Precedence (design §6):
 *   read-only → always refuse (`ReadOnlyError`)
 *   `block`   → needs `force === true` AND a present token
 *               (else `BLOCKED_BY_SAFETY`, or `APPROVAL_REQUIRED` when forced w/o token)
 *   `warn`    → needs a present token (else `APPROVAL_REQUIRED`)
 *   `info`/`ok` → proceed
 */
export function gate(report: SafetyReport, opts: GateOptions): void {
  if (opts.readOnly) {
    throw new ReadOnlyError();
  }

  // A token "counts" only if it is present AND (when a per-proposal token is
  // expected) it matches that expected token. A present-but-wrong token is
  // treated as no approval, so it funnels into the same APPROVAL_REQUIRED /
  // BLOCKED_BY_SAFETY refusals as a missing token.
  const tokenPresent = typeof opts.approvalToken === 'string' && opts.approvalToken.length > 0;
  const hasToken =
    tokenPresent &&
    (opts.expectedToken === undefined || tokensEqual(opts.approvalToken as string, opts.expectedToken));

  switch (report.verdict) {
    case 'block':
      if (!opts.force) {
        throw new TerrabaseError(
          'BLOCKED_BY_SAFETY',
          'Migration has a block-severity safety diagnostic; re-run with force to override.',
        );
      }
      if (!hasToken) {
        throw new TerrabaseError(
          'APPROVAL_REQUIRED',
          'Force-applying a block-severity migration requires an approval token.',
        );
      }
      return;
    case 'warn':
      if (!hasToken) {
        throw new TerrabaseError(
          'APPROVAL_REQUIRED',
          'A warn-severity migration requires an approval token.',
        );
      }
      return;
    case 'info':
    case 'ok':
      return;
  }
}
