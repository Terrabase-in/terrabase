import { parse, hasSqlDetails } from 'libpg-query';
import type { Node, ParseResult } from 'libpg-query';
import { ParseError } from '@terrabase-v2/core';

/** One statement out of a (possibly multi-statement) parsed SQL string. */
export interface ParsedStatement {
  /** 0-based position of this statement among its siblings. */
  index: number;
  /** Exact source text of this statement, trimmed, semicolon excluded. */
  sql: string;
  /** The statement's AST node, e.g. `{ DropStmt: {...} }`. */
  node: Node;
  /** Byte offset of this statement within the original input. */
  location: number;
  /** Byte length of this statement within the original input. */
  length: number;
}

function toParseError(err: unknown, sql: string): ParseError {
  if (err instanceof Error && hasSqlDetails(err)) {
    return new ParseError(err.sqlDetails.message, {
      cursorPosition: err.sqlDetails.cursorPosition,
      sql,
    });
  }
  const message = err instanceof Error ? err.message : 'Unknown SQL parse error';
  return new ParseError(message, { sql });
}

/**
 * Parse `sql` (which may contain multiple `;`-separated statements) into one
 * {@link ParsedStatement} per statement via libpg_query's real Postgres parser.
 * Rejects with a {@link ParseError} (never libpg_query's own error type) on
 * truly empty/whitespace-only input. Syntactically-empty-but-non-throwing input
 * (e.g. a comment-only string) resolves to an empty array instead, since
 * libpg_query itself does not treat that as an error.
 */
export async function parseStatements(sql: string): Promise<ParsedStatement[]> {
  // libpg_query's `parse()` is typed as `Promise<any>`; its resolved value is
  // actually shaped like `ParseResult` (verified against the installed WASM parser).
  const result = (await parse(sql).catch((err: unknown) => {
    throw toParseError(err, sql);
  })) as ParseResult;

  // `stmt_location`/`stmt_len` are byte offsets into the UTF-8 source, not
  // UTF-16 code unit offsets, so slicing must go through a `Buffer`, not `sql.slice`.
  const bytes = Buffer.from(sql, 'utf8');
  const stmts = result.stmts ?? [];
  return stmts.map((raw, index) => {
    if (raw.stmt === undefined) {
      throw new ParseError('Statement produced no AST node', { index, sql });
    }
    const location = raw.stmt_location ?? 0;
    const length = raw.stmt_len ?? bytes.length - location;
    return {
      index,
      sql: bytes
        .subarray(location, location + length)
        .toString('utf8')
        .trim(),
      node: raw.stmt,
      location,
      length,
    };
  });
}
