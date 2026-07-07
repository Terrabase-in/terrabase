/**
 * Split a (possibly multi-statement) SQL string into individual statements on
 * top-level `;`, while respecting single-quoted strings, double-quoted
 * identifiers, dollar-quoted bodies (tagged or not), and line/block comments so
 * embedded semicolons never cause a false split. Comments collapse to a single
 * space (Postgres treats them as whitespace, so token boundaries are preserved
 * and comment-only fragments drop out). Each result is trimmed; empties are
 * dropped.
 *
 * This is intentionally self-contained (no AST dependency) — the SQL reaching
 * apply has already been parsed and safety-analyzed upstream; here we only need
 * to execute each statement as its own round-trip.
 */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let current = '';
  let i = 0;
  const n = sql.length;

  while (i < n) {
    const ch = sql.charAt(i);
    const next = sql.charAt(i + 1);

    // Line comment: -- ... to end of line. Collapse to a space.
    if (ch === '-' && next === '-') {
      const nl = sql.indexOf('\n', i);
      i = nl === -1 ? n : nl;
      current += ' ';
      continue;
    }

    // Block comment: /* ... */ (Postgres allows nesting). Collapse to a space.
    if (ch === '/' && next === '*') {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (sql.charAt(j) === '/' && sql.charAt(j + 1) === '*') {
          depth++;
          j += 2;
        } else if (sql.charAt(j) === '*' && sql.charAt(j + 1) === '/') {
          depth--;
          j += 2;
        } else {
          j++;
        }
      }
      i = j;
      current += ' ';
      continue;
    }

    // Single-quoted string (doubled '' is an escape, not a terminator).
    if (ch === "'") {
      const end = scanQuoted(sql, i, "'");
      current += sql.slice(i, end);
      i = end;
      continue;
    }

    // Double-quoted identifier (doubled "" is an escape).
    if (ch === '"') {
      const end = scanQuoted(sql, i, '"');
      current += sql.slice(i, end);
      i = end;
      continue;
    }

    // Dollar-quoted string: $tag$ ... $tag$ (tag optional).
    if (ch === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) {
        const delim = m[0];
        const close = sql.indexOf(delim, i + delim.length);
        const end = close === -1 ? n : close + delim.length;
        current += sql.slice(i, end);
        i = end;
        continue;
      }
    }

    // Statement terminator.
    if (ch === ';') {
      pushTrimmed(out, current);
      current = '';
      i++;
      continue;
    }

    current += ch;
    i++;
  }

  pushTrimmed(out, current);
  return out;
}

/** Return the index just past a closing `quote`, honoring doubled-quote escapes. */
function scanQuoted(sql: string, start: number, quote: string): number {
  const n = sql.length;
  let j = start + 1;
  while (j < n) {
    if (sql.charAt(j) === quote) {
      if (sql.charAt(j + 1) === quote) {
        j += 2; // escaped quote
        continue;
      }
      return j + 1; // closing quote consumed
    }
    j++;
  }
  return n; // unterminated — consume the rest
}

function pushTrimmed(out: string[], fragment: string): void {
  const trimmed = fragment.trim();
  if (trimmed.length > 0) out.push(trimmed);
}
