import { parse } from 'pg-connection-string';

/**
 * Redact the password from a Postgres DSN so it is safe to log.
 * Works for both URL-style (`postgres://user:pw@host/db`) and libpq keyword
 * (`host=... password=...`) DSNs. On any failure, returns a fully-masked
 * placeholder rather than risk leaking the original string.
 */
export function redactDsn(dsn: string): string {
  try {
    // URL form: replace the password segment in `user:pw@`.
    const urlRedacted = dsn.replace(/(\/\/[^:/@\s]+:)([^@/\s]+)(@)/, '$1***$3');
    if (urlRedacted !== dsn) return urlRedacted;

    // Keyword form: mask `password=...` (quoted or bare). Applied directly
    // rather than via a parser, since libpq keyword strings are not URIs.
    return dsn.replace(/(password\s*=\s*)('[^']*'|"[^"]*"|[^\s]+)/i, '$1***');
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
