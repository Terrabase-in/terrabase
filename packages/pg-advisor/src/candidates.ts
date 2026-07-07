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
const CANDIDATE_CLAUSES = [
  'whereClause',
  'fromClause',
  'groupClause',
  'sortClause',
  'havingClause',
] as const;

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
 * Every `SELECT` payload reachable from a statement payload: the payload itself,
 * both sides of a set operation (`larg`/`rarg` of a `UNION`/`EXCEPT`/`INTERSECT`,
 * nested to any depth), and each CTE body (`withClause.ctes[].ctequery`). Each is
 * examined independently so its own `FROM` scope and filter columns are seen —
 * without this only the top payload's clauses are read, so set-operation and CTE
 * queries yield nothing.
 */
function eachSelectPayload(payload: Record<string, unknown>): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const stack: unknown[] = [payload];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === null || typeof cur !== 'object' || Array.isArray(cur)) continue;
    const p = cur as Record<string, unknown>;
    out.push(p);

    // Set operation: larg/rarg are bare SelectStmt payloads (or nested set-ops).
    if (p['larg'] !== undefined) stack.push(p['larg']);
    if (p['rarg'] !== undefined) stack.push(p['rarg']);

    // CTE bodies: withClause.ctes[].CommonTableExpr.ctequery is a tagged SelectStmt.
    const withClause = p['withClause'];
    const ctes =
      withClause !== null && typeof withClause === 'object'
        ? (withClause as { ctes?: unknown }).ctes
        : undefined;
    if (Array.isArray(ctes)) {
      for (const cte of ctes) {
        const ctequery =
          cte !== null && typeof cte === 'object'
            ? (cte as { CommonTableExpr?: { ctequery?: unknown } }).CommonTableExpr?.ctequery
            : undefined;
        if (ctequery !== null && typeof ctequery === 'object') {
          const inner = Object.values(ctequery)[0]; // unwrap { SelectStmt: payload }
          if (inner !== null && typeof inner === 'object') stack.push(inner);
        }
      }
    }
  }
  return out;
}

/** Collect the raw candidates (qualifier as written) from one select payload. */
function collectRawCandidates(payload: Record<string, unknown>): Candidate[] {
  const out: Candidate[] = [];
  for (const clause of CANDIDATE_CLAUSES) {
    const subtree = payload[clause];
    if (subtree === undefined) continue;
    const refs: unknown[] = [];
    collectColumnRefs(subtree, refs);
    for (const ref of refs) {
      const candidate = columnRefToCandidate(ref);
      if (candidate) out.push(candidate);
    }
  }
  return out;
}

/**
 * A statement's base relations: the alias/relname → real relname map and the
 * ordered list of `RangeVar` relnames actually in `FROM`. Subqueries in `FROM`
 * (`RangeSubselect`) are deliberately excluded — they are not relations we can
 * build an index on.
 */
interface RelationScope {
  aliasToRelname: Map<string, string>;
  baseRelations: string[];
}

/** Fold one `FROM` item (`RangeVar`, `JoinExpr`, …) into `scope`. */
function collectFromItem(item: unknown, scope: RelationScope): void {
  if (item === null || typeof item !== 'object') return;
  const first = Object.entries(item)[0];
  if (first === undefined) return;
  const [tag, payload] = first;
  if (payload === null || typeof payload !== 'object') return;
  const p = payload as Record<string, unknown>;

  if (tag === 'RangeVar') {
    const relname = p['relname'];
    if (typeof relname !== 'string') return;
    scope.baseRelations.push(relname);
    scope.aliasToRelname.set(relname, relname);
    const alias = p['alias'];
    const aliasname =
      alias !== null && typeof alias === 'object'
        ? (alias as { aliasname?: unknown }).aliasname
        : undefined;
    if (typeof aliasname === 'string') scope.aliasToRelname.set(aliasname, relname);
  } else if (tag === 'JoinExpr') {
    collectFromItem(p['larg'], scope);
    collectFromItem(p['rarg'], scope);
  }
  // RangeSubselect / functions / VALUES: not indexable base relations — skip.
}

/** Build the {@link RelationScope} for one statement payload from its `fromClause`. */
function buildRelationScope(payload: Record<string, unknown>): RelationScope {
  const scope: RelationScope = { aliasToRelname: new Map(), baseRelations: [] };
  const from = payload['fromClause'];
  if (Array.isArray(from)) {
    for (const item of from) collectFromItem(item, scope);
  }
  return scope;
}

/** Resolve a candidate's qualifier to a real relname, or `undefined` if it can't
 * be attributed to exactly one base relation in scope. */
function resolveTable(qualifier: string | undefined, scope: RelationScope): string | undefined {
  if (qualifier === undefined) {
    // Unqualified: safe to attribute only when there is exactly one base relation.
    return scope.baseRelations.length === 1 ? scope.baseRelations[0] : undefined;
  }
  return scope.aliasToRelname.get(qualifier);
}

/**
 * Parse `sql` and collect the columns referenced in its filter/order clauses —
 * `WHERE`, `JOIN ... ON`, `GROUP BY`, `ORDER BY` — across every statement. The
 * target/SELECT list is intentionally excluded (those columns are projected, not
 * filtered on). Qualifiers are returned exactly as written (an alias stays an
 * alias); see {@link extractResolvedCandidates} for relation-resolved output.
 * Results are de-duplicated by `table|column`, preserving first appearance.
 */
export async function extractCandidates(sql: string): Promise<Candidate[]> {
  const statements = await parseStatements(sql);
  const out: Candidate[] = [];
  const seen = new Set<string>();

  for (const stmt of statements) {
    const payload = payloadOf(stmt.node);
    if (!payload) continue;
    for (const select of eachSelectPayload(payload)) {
      for (const candidate of collectRawCandidates(select)) {
        const dedupeKey = `${candidate.table ?? ''}\x00${candidate.column}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        out.push(candidate);
      }
    }
  }
  return out;
}

/**
 * Like {@link extractCandidates}, but with every candidate's qualifier resolved
 * to the real relation an index would live on: a table alias is mapped back to
 * its `RangeVar` relname, and an unqualified column is attributed to the sole
 * base relation when the statement has exactly one. Candidates whose qualifier
 * cannot be resolved to a base relation — a subquery alias, or an unqualified
 * column with several relations in scope — are dropped, since no correct
 * `CREATE INDEX` target exists. Every returned candidate carries a defined,
 * real `table`; results are de-duplicated by resolved `table|column`.
 */
export async function extractResolvedCandidates(sql: string): Promise<Candidate[]> {
  const statements = await parseStatements(sql);
  const out: Candidate[] = [];
  const seen = new Set<string>();

  for (const stmt of statements) {
    const payload = payloadOf(stmt.node);
    if (!payload) continue;
    for (const select of eachSelectPayload(payload)) {
      const scope = buildRelationScope(select);
      for (const candidate of collectRawCandidates(select)) {
        const table = resolveTable(candidate.table, scope);
        if (table === undefined) continue;
        const dedupeKey = `${table}\x00${candidate.column}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        out.push({ table, column: candidate.column });
      }
    }
  }
  return out;
}
