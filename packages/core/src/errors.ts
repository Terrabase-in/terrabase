/**
 * Typed error hierarchy. Never leak internals (DSNs, stack traces with secrets)
 * to clients — callers map `code` to a safe, user-facing message.
 */

export type TerrabaseErrorCode =
  | 'PARSE_ERROR'
  | 'NO_DATABASE'
  | 'NO_LLM'
  | 'PROPOSAL_NOT_FOUND'
  | 'PROPOSAL_MODIFIED'
  | 'APPROVAL_REQUIRED'
  | 'BLOCKED_BY_SAFETY'
  | 'READ_ONLY'
  | 'NO_TARGET'
  | 'CONFIG_ERROR'
  | 'VALIDATION_ERROR'
  | 'LLM_INVALID_OUTPUT'
  | 'EXTENSION_MISSING';

export class TerrabaseError extends Error {
  readonly code: TerrabaseErrorCode;
  /** Optional extra context that is safe to surface to the caller. */
  readonly details?: Record<string, unknown> | undefined;

  constructor(code: TerrabaseErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'TerrabaseError';
    this.code = code;
    this.details = details;
  }
}

/** SQL could not be parsed by libpg_query. */
export class ParseError extends TerrabaseError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('PARSE_ERROR', message, details);
    this.name = 'ParseError';
  }
}

/** A live database connection is required but unavailable. */
export class NoDatabaseError extends TerrabaseError {
  constructor(message = 'No database connection is configured or reachable.') {
    super('NO_DATABASE', message);
    this.name = 'NoDatabaseError';
  }
}

/** The advisory LLM (Ollama) is required for this path but unreachable. */
export class NoLlmError extends TerrabaseError {
  constructor(message = 'Ollama is not reachable. Provide `sql` directly instead of `intent`.') {
    super('NO_LLM', message);
    this.name = 'NoLlmError';
  }
}

export class NoTargetError extends TerrabaseError {
  constructor(
    message = 'No database target for this invocation. Declare TERRABASE_DATABASE_URL in the calling project, or pass an explicit dsn.',
  ) {
    super('NO_TARGET', message);
    this.name = 'NoTargetError';
  }
}

/** Writes are disabled (analysis-only deployment). */
export class ReadOnlyError extends TerrabaseError {
  constructor(message = 'Server is in read-only mode; apply_migration is disabled.') {
    super('READ_ONLY', message);
    this.name = 'ReadOnlyError';
  }
}
