import { parse } from 'pg-connection-string';

/**
 * Redact the password from a Postgres DSN so it is safe to log.
 * Works for both URL-style (`postgres://user:pw@host/db`) and libpq keyword
 * (`host=... password=...`) DSNs. On any failure, returns a fully-masked
 * placeholder rather than risk leaking the original string.
 */
export function redactDsn(dsn: string): string {
  try {
    // Apply BOTH forms globally: a single log line can carry more than one DSN
    // (e.g. a pool fallback error), and every password must be masked, not just
    // the first. URL form (`user:pw@`) then libpq keyword form (`password=...`).
    const urlRedacted = dsn.replace(/(\/\/[^:/@\s]+:)([^@/\s]+)(@)/g, '$1***$3');
    return urlRedacted.replace(/(password\s*=\s*)('[^']*'|"[^"]*"|[^\s]+)/gi, '$1***');
  } catch {
    return '***redacted-dsn***';
  }
}

/** Parsed, non-secret connection metadata safe for logs/diagnostics. */
export interface SafeConnectionInfo {
  host: string | undefined;
  port: string | undefined;
  database: string | undefined;
  user: string | undefined;
}

/** Extract connection metadata with the password intentionally omitted. */
export function safeConnectionInfo(dsn: string): SafeConnectionInfo {
  const parsed = parse(dsn);
  return {
    host: parsed.host ?? undefined,
    port: parsed.port ?? undefined,
    database: parsed.database ?? undefined,
    user: parsed.user ?? undefined,
  };
}
