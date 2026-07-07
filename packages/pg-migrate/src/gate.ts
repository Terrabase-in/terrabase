import { ReadOnlyError, TerrabaseError, type SafetyReport } from '@terrabase-v2/core';

/** Inputs to the approval gate (design §6). */
export interface GateOptions {
  /** Force-override a `block` verdict. Meaningless without an approval token. */
  force: boolean;
  /** Opaque approval token proving explicit sign-off. */
  approvalToken?: string | undefined;
  /** Server is analysis-only; apply is refused outright. */
  readOnly: boolean;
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

  const hasToken = typeof opts.approvalToken === 'string' && opts.approvalToken.length > 0;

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
