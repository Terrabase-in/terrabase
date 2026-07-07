import { TerrabaseError, redactDsn } from '@terrabase-v2/core';
import { MigrationApplyError } from '@terrabase-v2/pg-migrate';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

/** Build an error tool result (`isError: true`) carrying a single text block. */
export function toolError(text: string): CallToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

/** Build a successful tool result with both a human text block and structured content. */
export function toolSuccess(text: string, structuredContent: Record<string, unknown>): CallToolResult {
  return { content: [{ type: 'text', text }], structuredContent };
}

/**
 * Map any thrown value to a safe, user-facing tool error. Typed
 * {@link TerrabaseError}s (and {@link MigrationApplyError}) carry
 * caller-safe, already-redacted messages, surfaced with their stable code so an
 * agent can branch on it. Everything else is treated as unexpected: a redacted
 * diagnostic goes to stderr (never stdout — that is the JSON-RPC transport) and
 * the caller sees only a generic message, so stack traces / DSNs / driver
 * internals never leak.
 */
export function toToolError(err: unknown): CallToolResult {
  if (err instanceof TerrabaseError) {
    return toolError(`${err.code}: ${redactDsn(err.message)}`);
  }
  if (err instanceof MigrationApplyError) {
    const state = err.sqlState ? ` (SQLSTATE ${err.sqlState})` : '';
    return toolError(`${err.code}: ${redactDsn(err.message)}${state}`);
  }
  const detail = redactDsn(err instanceof Error ? err.message : String(err));
  console.error('[terrabase] unexpected tool error:', detail);
  return toolError('INTERNAL_ERROR: An unexpected error occurred.');
}
