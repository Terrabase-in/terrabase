import { parseStatements } from '@terrabase-v2/pg-ast';

/**
 * Split a (possibly multi-statement) SQL string into individual statement texts,
 * one round-trip per statement for apply. This delegates to the real Postgres
 * parser (`@terrabase-v2/pg-ast`'s `parseStatements`), which correctly handles
 * E-strings and backslash escapes, dollar-quoting, quoted identifiers, and
 * comments — things a hand-rolled lexer gets wrong (the previous implementation
 * mis-split `SELECT E'\';' AS x;` into two invalid fragments and merged
 * `SELECT E'\'' ; DROP TABLE secret;` into one). Project rule: never hand-roll
 * SQL parsing.
 *
 * Each returned statement is the exact source slice, trimmed with its trailing
 * semicolon excluded. Comment-only / no-statement input resolves to `[]`;
 * truly empty/whitespace-only or syntactically invalid input rejects with a
 * `ParseError`.
 */
export async function splitStatements(sql: string): Promise<string[]> {
  const statements = await parseStatements(sql);
  return statements.map((statement) => statement.sql);
}
