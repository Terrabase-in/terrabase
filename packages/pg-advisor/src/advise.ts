import { z } from 'zod';
import { NoDatabaseError } from '@terrabase-v2/core';
import { parseExplain } from './explain.js';
import type { PlanNode } from './explain.js';
import { extractResolvedCandidates } from './candidates.js';

/** Minimal result shape shared by `pg`'s `query()` and any injected fake. */
export interface QueryResult {
  rows: unknown[];
}

/**
 * An injectable query executor. In production this wraps `pg`'s
 * `pool.query(text, params)`; in tests it is a fake returning canned rows, so
 * every advisor branch is unit-testable offline.
 */
export type QueryRunner = (text: string, params?: unknown[]) => Promise<QueryResult>;

/** Kinds of advice the advisor can produce. */
export type RecommendationKind =
  | 'create-index'
  | 'missing-fk-index'
  | 'drop-unused-index'
  | 'drop-duplicate-index';

/** One index recommendation. */
export interface Recommendation {
  kind: RecommendationKind;
  /** The table the recommendation concerns. */
  table: string;
  /** Index key columns (empty for pure drops). */
  columns: string[];
  /** Ready-to-run SQL for the suggested change. */
  ddl: string;
  /** Why this is recommended. */
  rationale: string;
  /** Which tier produced it: 2 = HypoPG simulation, 1 = catalog heuristic. */
  tier: 1 | 2;
  /** Existing index name, for drop recommendations. */
  index?: string;
  /** Planner cost before the (hypothetical) index, for Tier-2 recommendations. */
  estimatedCostBefore?: number;
  /** Planner cost after the (hypothetical) index, for Tier-2 recommendations. */
  estimatedCostAfter?: number;
}

/** Options for {@link adviseIndex}. */
export interface AdviseOptions {
  /** Minimum fractional cost reduction for a Tier-2 recommendation. Default 0.1. */
  minImprovement?: number;
  /** Skip HypoPG simulation and use only catalog (Tier-1) checks. */
  forceTier1?: boolean;
}

/** Double-quote and escape a raw identifier so it survives verbatim in DDL,
 * preserving case and tolerating reserved words / embedded quotes. */
function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export const HYPOPG_CHECK_SQL = `SELECT 1 AS present FROM pg_extension WHERE extname = 'hypopg'`;
const HYPOPG_RESET_SQL = `SELECT hypopg_reset()`;
const HYPOPG_CREATE_SQL = `SELECT indexname FROM hypopg_create_index($1)`;

export const MISSING_FK_INDEX_SQL = `
  SELECT c.conrelid::regclass::text AS table_name,
         array_to_string(array_agg(a.attname ORDER BY k.ord), ',') AS columns,
         c.conname AS constraint_name
  FROM pg_constraint c
  CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
  JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
  WHERE c.contype = 'f'
    AND NOT EXISTS (
      SELECT 1 FROM pg_index i
      WHERE i.indrelid = c.conrelid
        AND (i.indkey::smallint[])[0:cardinality(c.conkey) - 1] @> c.conkey
        AND c.conkey <@ (i.indkey::smallint[])[0:cardinality(c.conkey) - 1]
    )
  GROUP BY c.conrelid, c.conname`;

export const UNUSED_INDEX_SQL = `
  SELECT s.relname AS table_name,
         s.indexrelname AS index_name,
         s.idx_scan AS index_scans
  FROM pg_stat_user_indexes s
  JOIN pg_index i ON i.indexrelid = s.indexrelid
  WHERE s.idx_scan = 0 AND NOT i.indisprimary AND NOT i.indisunique`;

export const DUPLICATE_INDEX_SQL = `
  SELECT c.relname AS table_name,
         i1.indexrelid::regclass::text AS index_name,
         i2.indexrelid::regclass::text AS duplicate_of
  FROM pg_index i1
  JOIN pg_index i2 ON i1.indrelid = i2.indrelid
    AND i1.indexrelid < i2.indexrelid
    AND i1.indkey::text = i2.indkey::text
  JOIN pg_class c ON c.oid = i1.indrelid`;

const MissingFkRow = z.object({
  table_name: z.string(),
  columns: z.string(),
  constraint_name: z.string(),
});
const UnusedIndexRow = z.object({
  table_name: z.string(),
  index_name: z.string(),
  index_scans: z.coerce.number().optional(),
});
const DuplicateIndexRow = z.object({
  table_name: z.string(),
  index_name: z.string(),
  duplicate_of: z.string(),
});
const CreatedIndexRow = z.object({ indexname: z.string() });

/** Depth-first: does any node use a HypoPG hypothetical index? Their names are
 * `<oid>btree_…`, i.e. they start with `<`, which no real index name does. */
function usesHypotheticalIndex(tree: PlanNode): boolean {
  const stack: PlanNode[] = [tree];
  while (stack.length > 0) {
    const node = stack.pop() as PlanNode;
    const name = node['Index Name'];
    if (typeof name === 'string' && name.startsWith('<')) return true;
    if (node.Plans) stack.push(...node.Plans);
  }
  return false;
}

/** Run `EXPLAIN (FORMAT JSON)` for `sql` and return the parsed tree + root cost. */
async function explain(runner: QueryRunner, sql: string): Promise<{ tree: PlanNode; cost: number }> {
  const { rows } = await runner(`EXPLAIN (FORMAT JSON) ${sql}`);
  const first = rows[0];
  const planValue =
    first && typeof first === 'object' && 'QUERY PLAN' in first
      ? (first as Record<string, unknown>)['QUERY PLAN']
      : first;
  const tree = parseExplain(planValue);
  return { tree, cost: tree['Total Cost'] };
}

async function detectHypopg(runner: QueryRunner): Promise<boolean> {
  try {
    const { rows } = await runner(HYPOPG_CHECK_SQL);
    return rows.length > 0;
  } catch {
    return false;
  }
}

async function adviseTier2(
  runner: QueryRunner,
  sql: string,
  minImprovement: number,
): Promise<Recommendation[]> {
  const candidates = (await extractResolvedCandidates(sql)).filter(
    (c): c is { table: string; column: string } => c.table !== undefined,
  );
  if (candidates.length === 0) return [];

  const baseline = await explain(runner, sql);
  const recs: Recommendation[] = [];

  for (const cand of candidates) {
    const ddl = `CREATE INDEX ON ${quoteIdent(cand.table)} (${quoteIdent(cand.column)})`;
    try {
      await runner(HYPOPG_RESET_SQL);
      const created = await runner(HYPOPG_CREATE_SQL, [ddl]);
      CreatedIndexRow.parse(created.rows[0]); // validate hypopg actually created one
      const after = await explain(runner, sql);
      const improvement = baseline.cost > 0 ? (baseline.cost - after.cost) / baseline.cost : 0;
      if (usesHypotheticalIndex(after.tree) && improvement >= minImprovement) {
        recs.push({
          kind: 'create-index',
          table: cand.table,
          columns: [cand.column],
          ddl,
          rationale: `HypoPG simulation: planner adopts this index, cutting cost ${baseline.cost} → ${after.cost}.`,
          tier: 2,
          estimatedCostBefore: baseline.cost,
          estimatedCostAfter: after.cost,
        });
      }
    } catch {
      // A failed candidate (e.g. hypopg rejected the DDL) is skipped, not fatal.
    }
  }
  await runner(HYPOPG_RESET_SQL).catch(() => undefined); // best-effort cleanup

  // Rank by absolute cost saved, largest first.
  recs.sort(
    (a, b) =>
      (b.estimatedCostBefore! - b.estimatedCostAfter!) -
      (a.estimatedCostBefore! - a.estimatedCostAfter!),
  );
  return recs;
}

async function adviseTier1(runner: QueryRunner): Promise<Recommendation[]> {
  const recs: Recommendation[] = [];

  const fk = await runner(MISSING_FK_INDEX_SQL);
  for (const raw of fk.rows) {
    const row = MissingFkRow.parse(raw);
    const columns = row.columns.split(',').map((s) => s.trim());
    recs.push({
      kind: 'missing-fk-index',
      table: row.table_name,
      columns,
      // `table_name` is `regclass::text` (already a safe, schema-aware reference);
      // the column attnames are raw, so quote each of them.
      ddl: `CREATE INDEX ON ${row.table_name} (${columns.map(quoteIdent).join(', ')})`,
      rationale: `Foreign key "${row.constraint_name}" has no covering index; joins and cascades will seq-scan.`,
      tier: 1,
    });
  }

  // A single index can surface as both a duplicate and an unused index. Dedup
  // drop recommendations by index name, keeping the first (higher-priority)
  // rationale — duplicates are collected before unused below.
  const droppedIndexes = new Set<string>();

  const dup = await runner(DUPLICATE_INDEX_SQL);
  for (const raw of dup.rows) {
    const row = DuplicateIndexRow.parse(raw);
    if (droppedIndexes.has(row.index_name)) continue;
    droppedIndexes.add(row.index_name);
    recs.push({
      kind: 'drop-duplicate-index',
      table: row.table_name,
      columns: [],
      index: row.index_name,
      ddl: `DROP INDEX ${row.index_name}`,
      rationale: `Duplicate of "${row.duplicate_of}"; wastes storage and slows writes.`,
      tier: 1,
    });
  }

  const unused = await runner(UNUSED_INDEX_SQL);
  for (const raw of unused.rows) {
    const row = UnusedIndexRow.parse(raw);
    if (droppedIndexes.has(row.index_name)) continue;
    droppedIndexes.add(row.index_name);
    recs.push({
      kind: 'drop-unused-index',
      table: row.table_name,
      columns: [],
      index: row.index_name,
      ddl: `DROP INDEX ${row.index_name}`,
      rationale: `Never scanned (idx_scan = 0); wastes storage and slows writes.`,
      tier: 1,
    });
  }

  return recs; // already emitted in priority order: missing-fk, duplicate, unused
}

/**
 * Advise indexes for `sql`. With HypoPG present (Tier-2), simulates a
 * hypothetical index per candidate column and keeps those the planner adopts
 * that lower cost, ranked by savings. Without HypoPG — or with `forceTier1` —
 * degrades gracefully to catalog heuristics (Tier-1): missing FK indexes,
 * duplicate indexes, and unused indexes. Throws {@link NoDatabaseError} when no
 * runner is supplied.
 */
export async function adviseIndex(
  runner: QueryRunner | undefined,
  sql: string,
  opts?: AdviseOptions,
): Promise<Recommendation[]> {
  if (!runner) throw new NoDatabaseError();

  const minImprovement = opts?.minImprovement ?? 0.1;
  const useHypopg = !opts?.forceTier1 && (await detectHypopg(runner));
  return useHypopg ? adviseTier2(runner, sql, minImprovement) : adviseTier1(runner);
}
