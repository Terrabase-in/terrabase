import { createHash } from 'node:crypto';

/**
 * Prepare SQL for integrity checksumming. This is a *tamper* checksum, not an
 * equivalence checksum: it must treat ANY change to the SQL as a change. So the
 * only normalization applied is a single leading/trailing whitespace trim —
 * internal whitespace, whitespace inside `'...'` literals and `"..."`
 * identifiers, trailing semicolons, and statement order are all preserved and
 * therefore integrity-significant. Collapsing internal whitespace (as an earlier
 * version did) is a SEMANTIC change that let `role='read  only'` and
 * `role='read only'` hash identically, so a tampered proposal could pass the
 * "unmodified" check; that collapsing is intentionally gone.
 */
export function normalizeSql(sql: string): string {
  return sql.trim();
}

/**
 * Deterministic sha256 (hex) over the raw (only outer-trimmed) SQL. Used to
 * detect whether a stored proposal was modified in any way between propose and
 * apply — since apply trusts the stored report and never re-analyzes, this hash
 * is the sole tamper barrier and must change on any byte change to the SQL body.
 */
export function computeChecksum(sql: string): string {
  return createHash('sha256').update(normalizeSql(sql), 'utf8').digest('hex');
}
