/**
 * Postgres version handling. Several safety rules relax on newer servers
 * (e.g. non-volatile column defaults stop rewriting the table at PG11), so the
 * analyzer is always given a concrete major version.
 */

export const DEFAULT_PG_VERSION = 16;

/**
 * Parse a major version from a Postgres `version()` string or a bare number.
 * Accepts `"16.2"`, `"16"`, `"PostgreSQL 15.4 on x86_64..."`, `160002` (num).
 * Returns {@link DEFAULT_PG_VERSION} when nothing parseable is found.
 */
export function parsePgMajor(input: string | number): number {
  if (typeof input === 'number') {
    // server_version_num form: 160002 => 16, 90624 => 9 (…6).
    if (input >= 100000) return Math.floor(input / 10000);
    if (input >= 10000) return Math.floor(input / 10000);
    return input;
  }
  const match = input.match(/(\d+)(?:\.(\d+))?/);
  if (!match || match[1] === undefined) return DEFAULT_PG_VERSION;
  const first = Number(match[1]);
  // Pre-10 Postgres used major.minor (e.g. 9.6); treat the pair as the major.
  if (first === 9 && match[2] !== undefined) return 9;
  return first;
}

/** True when `version` is at least `min` (both major versions). */
export function atLeast(version: number, min: number): boolean {
  return version >= min;
}
