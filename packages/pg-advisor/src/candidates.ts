import { parseStatements } from '@terrabase-v2/pg-ast';
import type { Node } from '@terrabase-v2/pg-ast';

/** A column that might benefit from an index, with its table when known. */
export interface Candidate {
  /** The immediate table qualifier, when the reference was qualified. */
  table?: string;
  /** The referenced column name. */
  column: string;
}

/** Statement-payload clauses whose column references make good index candidates. */
const CANDIDATE_CLAUSES = ['whereClause', 'fromClause', 'groupClause', 'sortClause'] as const;

/** Turn one `ColumnRef` payload (`{ fields: [...] }`) into a Candidate, or
 * `null` for `*` / `t.*` references (which are not index candidates). */
function columnRefToCandidate(ref: unknown): Candidate | null {
  if (ref === null || typeof ref !== 'object') return null;
  const fields = (ref as { fields?: unknown }).fields;
  if (!Array.isArray(fields)) return null;

  const parts: string[] = [];
  for (const field of fields) {
    if (field === null || typeof field !== 'object') return null;
    if ('A_Star' in field) return null; // `*` — skip entirely
    const str = (field as { String?: { sval?: unknown } }).String;
    if (str && typeof str.sval === 'string') parts.push(str.sval);
  }

  const column = parts[parts.length - 1];
  if (column === undefined) return null;
  const table = parts[parts.length - 2];
  return table !== undefined ? { table, column } : { column };
}

/** The single payload value of a tagged AST node (`{ Tag: payload }`). */
function payloadOf(node: Node): Record<string, unknown> | undefined {
  const value = Object.values(node)[0];
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : undefined;
}

const TAG_PATTERN = /^[A-Z]/;

/**
 * Collect the payload of every `ColumnRef` under `value`, but never descend into
 * a subquery's projection: any `targetList` key (a SELECT list, whether the top
 * statement's or a nested `SubLink`/`RangeSubselect`/CTE subquery's) is skipped.
 * A subquery's own `WHERE`/`JOIN` filters are still visited — those columns are
 * filtered on, so they remain legitimate candidates.
 */
function collectColumnRefs(value: unknown, out: unknown[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectColumnRefs(item, out);
    return;
  }
  if (value === null || typeof value !== 'object') return;

  const entries = Object.entries(value);
  const first = entries[0];
  if (entries.length === 1 && first !== undefined && TAG_PATTERN.test(first[0])) {
    const [tag, payload] = first;
    if (tag === 'ColumnRef') {
      out.push(payload);
      return;
    }
    collectColumnRefs(payload, out);
    return;
  }

  for (const [key, val] of entries) {
    if (key === 'targetList') continue; // never descend into a SELECT projection list
    collectColumnRefs(val, out);
  }
}

/**
 * Parse `sql` and collect the columns referenced in its filter/order clauses —
 * `WHERE`, `JOIN ... ON`, `GROUP BY`, `ORDER BY` — across every statement. The
 * target/SELECT list is intentionally excluded (those columns are projected, not
 * filtered on). Results are de-duplicated by `table|column`, preserving first
 * appearance.
 */
export async function extractCandidates(sql: string): Promise<Candidate[]> {
  const statements = await parseStatements(sql);
  const out: Candidate[] = [];
  const seen = new Set<string>();

  for (const stmt of statements) {
    const payload = payloadOf(stmt.node);
    if (!payload) continue;
    for (const clause of CANDIDATE_CLAUSES) {
      const subtree = payload[clause];
      if (subtree === undefined) continue;
      const refs: unknown[] = [];
      collectColumnRefs(subtree, refs);
      for (const ref of refs) {
        const candidate = columnRefToCandidate(ref);
        if (!candidate) continue;
        const dedupeKey = `${candidate.table ?? ''}\x00${candidate.column}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        out.push(candidate);
      }
    }
  }
  return out;
}
