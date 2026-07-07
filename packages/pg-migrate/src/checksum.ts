import { createHash } from 'node:crypto';

/**
 * Normalize SQL for checksumming so cosmetically-different-but-equivalent
 * proposals hash the same: collapse internal whitespace runs to a single space,
 * trim, then drop any trailing semicolons (and the space around them).
 * Semicolons *between* statements are preserved so statement order still matters.
 */
export function normalizeSql(sql: string): string {
  const collapsed = sql.replace(/\s+/g, ' ').trim();
  return collapsed.replace(/[\s;]+$/g, '');
}

/**
 * Deterministic sha256 (hex) over the normalized SQL. Used to detect whether a
 * stored proposal was modified between propose and apply.
 */
export function computeChecksum(sql: string): string {
  return createHash('sha256').update(normalizeSql(sql), 'utf8').digest('hex');
}
