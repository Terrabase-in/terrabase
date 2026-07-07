import { describe, it, expect } from 'vitest';
import { NoDatabaseError } from '@terrabase-v2/core';
import { adviseIndex } from '../src/advise.js';
import type { QueryRunner } from '../src/advise.js';

// --- Fake query-runner infrastructure (no network) ---------------------------

interface FakeConfig {
  hypopg?: boolean;
  /** Given the active hypothetical-index DDL (or null), return a QUERY PLAN array. */
  explainFor?: (activeDdl: string | null) => unknown;
  createdName?: string;
  tier1?: {
    missingFk?: Record<string, unknown>[];
    unused?: Record<string, unknown>[];
    duplicate?: Record<string, unknown>[];
  };
}

function seqScanPlan(cost: number): unknown {
  return [{ Plan: { 'Node Type': 'Seq Scan', 'Relation Name': 't1', 'Total Cost': cost, 'Plan Rows': 100000 } }];
}
function indexScanPlan(cost: number, indexName: string): unknown {
  return [
    {
      Plan: {
        'Node Type': 'Index Scan',
        'Relation Name': 't1',
        'Index Name': indexName,
        'Total Cost': cost,
        'Plan Rows': 1,
      },
    },
  ];
}

function makeRunner(cfg: FakeConfig): { runner: QueryRunner; calls: string[] } {
  let activeDdl: string | null = null;
  const calls: string[] = [];
  const runner: QueryRunner = async (text, params) => {
    calls.push(text);
    if (text.includes('pg_extension')) {
      return { rows: cfg.hypopg ? [{ present: 1 }] : [] };
    }
    if (text.includes('hypopg_reset')) {
      activeDdl = null;
      return { rows: [{ hypopg_reset: '' }] };
    }
    if (text.includes('hypopg_create_index')) {
      activeDdl = String((params ?? [])[0]);
      return { rows: [{ indexname: cfg.createdName ?? '<1>btree_t1_a', indexrelid: 1 }] };
    }
    if (text.startsWith('EXPLAIN')) {
      const plan = cfg.explainFor ? cfg.explainFor(activeDdl) : seqScanPlan(1000);
      return { rows: [{ 'QUERY PLAN': plan }] };
    }
    if (text.includes('pg_constraint')) return { rows: cfg.tier1?.missingFk ?? [] };
    if (text.includes('pg_stat_user_indexes')) return { rows: cfg.tier1?.unused ?? [] };
    if (text.includes('i1.indrelid')) return { rows: cfg.tier1?.duplicate ?? [] };
    return { rows: [] };
  };
  return { runner, calls };
}

// --- Tests -------------------------------------------------------------------

describe('adviseIndex — no runner', () => {
  it('throws NoDatabaseError when the runner is undefined', async () => {
    await expect(adviseIndex(undefined, 'SELECT 1')).rejects.toThrow(NoDatabaseError);
  });
});

describe('adviseIndex — Tier-2 (HypoPG present)', () => {
  const sql = 'SELECT * FROM t1 WHERE t1.a = 1';

  it('recommends an index the planner adopts and that lowers cost', async () => {
    const { runner } = makeRunner({
      hypopg: true,
      explainFor: (ddl) => (ddl ? indexScanPlan(10, '<1>btree_t1_a') : seqScanPlan(1000)),
    });
    const recs = await adviseIndex(runner, sql);
    expect(recs).toHaveLength(1);
    expect(recs[0]?.kind).toBe('create-index');
    expect(recs[0]?.tier).toBe(2);
    expect(recs[0]?.table).toBe('t1');
    expect(recs[0]?.columns).toEqual(['a']);
    expect(recs[0]?.ddl).toBe('CREATE INDEX ON "t1" ("a")');
    expect(recs[0]?.estimatedCostBefore).toBe(1000);
    expect(recs[0]?.estimatedCostAfter).toBe(10);
  });

  it('does NOT recommend when the planner ignores the hypothetical index', async () => {
    const { runner } = makeRunner({
      hypopg: true,
      explainFor: () => seqScanPlan(1000), // planner never switches to an index scan
    });
    expect(await adviseIndex(runner, sql)).toEqual([]);
  });

  it('does NOT recommend when cost improvement is below the threshold', async () => {
    const { runner } = makeRunner({
      hypopg: true,
      // adopts an index but barely helps: 1000 -> 995 (<10%)
      explainFor: (ddl) => (ddl ? indexScanPlan(995, '<1>btree_t1_a') : seqScanPlan(1000)),
    });
    expect(await adviseIndex(runner, sql)).toEqual([]);
  });

  it('ranks multiple recommendations by cost savings, descending', async () => {
    // Two candidates (a from WHERE, b from ORDER BY); both adopted, different savings.
    const twoCol = 'SELECT * FROM t1 WHERE t1.a = 1 ORDER BY t1.b';
    const { runner } = makeRunner({
      hypopg: true,
      explainFor: (ddl) => {
        if (ddl?.includes('("a")')) return indexScanPlan(500, '<1>btree_t1_a'); // saves 500
        if (ddl?.includes('("b")')) return indexScanPlan(100, '<1>btree_t1_b'); // saves 900
        return seqScanPlan(1000);
      },
    });
    const recs = await adviseIndex(runner, twoCol);
    expect(recs.map((r) => r.columns[0])).toEqual(['b', 'a']);
  });
});

describe('adviseIndex — Tier-2 relation resolution (F1)', () => {
  it('recommends an index for an UNQUALIFIED column on the sole base relation', async () => {
    const { runner } = makeRunner({
      hypopg: true,
      explainFor: (ddl) => (ddl ? indexScanPlan(10, '<1>btree_orders') : seqScanPlan(1000)),
    });
    const recs = await adviseIndex(runner, 'SELECT * FROM orders WHERE customer_id = 42');
    expect(recs).toHaveLength(1);
    expect(recs[0]?.tier).toBe(2);
    expect(recs[0]?.table).toBe('orders');
    expect(recs[0]?.columns).toEqual(['customer_id']);
  });

  it('resolves a table alias to the real relation in the recommendation and DDL', async () => {
    const { runner } = makeRunner({
      hypopg: true,
      explainFor: (ddl) => (ddl ? indexScanPlan(10, '<1>btree_orders') : seqScanPlan(1000)),
    });
    const recs = await adviseIndex(runner, 'SELECT * FROM orders o WHERE o.customer_id = 1');
    expect(recs).toHaveLength(1);
    expect(recs[0]?.table).toBe('orders');
    // DDL targets the real relation, never the alias `o`.
    expect(recs[0]?.ddl).toContain('orders');
    expect(recs[0]?.ddl).not.toMatch(/\bON o\b/);
  });
});

describe('adviseIndex — identifier quoting (F2)', () => {
  it('quotes a mixed-case column and its table in Tier-2 DDL', async () => {
    const { runner } = makeRunner({
      hypopg: true,
      explainFor: (ddl) => (ddl ? indexScanPlan(10, '<1>btree_x') : seqScanPlan(1000)),
    });
    const recs = await adviseIndex(runner, 'SELECT * FROM t WHERE "userId" = 1');
    expect(recs).toHaveLength(1);
    expect(recs[0]?.ddl).toBe('CREATE INDEX ON "t" ("userId")');
  });

  it('quotes a reserved-word column in Tier-2 DDL', async () => {
    const { runner } = makeRunner({
      hypopg: true,
      explainFor: (ddl) => (ddl ? indexScanPlan(10, '<1>btree_x') : seqScanPlan(1000)),
    });
    const recs = await adviseIndex(runner, 'SELECT * FROM t WHERE "select" = 1');
    expect(recs[0]?.ddl).toContain('"select"');
  });

  it('quotes reserved-word columns in Tier-1 missing-FK DDL', async () => {
    const { runner } = makeRunner({
      hypopg: false,
      tier1: {
        missingFk: [{ table_name: 'orders', columns: 'select', constraint_name: 'fk' }],
      },
    });
    const recs = await adviseIndex(runner, 'SELECT * FROM orders WHERE orders.id = 1');
    const fk = recs.find((r) => r.kind === 'missing-fk-index');
    expect(fk?.ddl).toContain('("select")');
  });
});

describe('adviseIndex — Tier-1 fallback (no HypoPG)', () => {
  const sql = 'SELECT * FROM orders WHERE orders.customer_id = 1';

  it('degrades gracefully to catalog checks and returns tier-1 recommendations', async () => {
    const { runner } = makeRunner({
      hypopg: false,
      tier1: {
        missingFk: [{ table_name: 'orders', columns: 'customer_id', constraint_name: 'orders_customer_fk' }],
        unused: [{ table_name: 'orders', index_name: 'orders_stale_idx', index_scans: 0 }],
        duplicate: [{ table_name: 'orders', index_name: 'dup_idx', duplicate_of: 'orig_idx' }],
      },
    });
    const recs = await adviseIndex(runner, sql);
    expect(recs.every((r) => r.tier === 1)).toBe(true);
    const kinds = recs.map((r) => r.kind);
    expect(kinds).toContain('missing-fk-index');
    expect(kinds).toContain('drop-unused-index');
    expect(kinds).toContain('drop-duplicate-index');
  });

  it('ranks tier-1 recommendations: missing FK index first, then duplicate, then unused', async () => {
    const { runner } = makeRunner({
      hypopg: false,
      tier1: {
        unused: [{ table_name: 'orders', index_name: 'stale', index_scans: 0 }],
        duplicate: [{ table_name: 'orders', index_name: 'dup', duplicate_of: 'orig' }],
        missingFk: [{ table_name: 'orders', columns: 'customer_id', constraint_name: 'fk' }],
      },
    });
    const recs = await adviseIndex(runner, sql);
    expect(recs.map((r) => r.kind)).toEqual([
      'missing-fk-index',
      'drop-duplicate-index',
      'drop-unused-index',
    ]);
  });

  it('builds a correct CREATE INDEX ddl for a missing FK (multi-column)', async () => {
    const { runner } = makeRunner({
      hypopg: false,
      tier1: {
        missingFk: [{ table_name: 'line_items', columns: 'order_id,product_id', constraint_name: 'fk2' }],
      },
    });
    const recs = await adviseIndex(runner, sql);
    const fk = recs.find((r) => r.kind === 'missing-fk-index');
    expect(fk?.columns).toEqual(['order_id', 'product_id']);
    expect(fk?.ddl).toBe('CREATE INDEX ON line_items ("order_id", "product_id")');
  });

  it('drop recommendations carry the existing index name and a DROP INDEX ddl', async () => {
    const { runner } = makeRunner({
      hypopg: false,
      tier1: { unused: [{ table_name: 'orders', index_name: 'orders_stale_idx', index_scans: 0 }] },
    });
    const recs = await adviseIndex(runner, sql);
    const drop = recs.find((r) => r.kind === 'drop-unused-index');
    expect(drop?.index).toBe('orders_stale_idx');
    expect(drop?.ddl).toBe('DROP INDEX orders_stale_idx');
  });

  it('dedups an index that is both duplicate and unused into one drop rec', async () => {
    const { runner } = makeRunner({
      hypopg: false,
      tier1: {
        duplicate: [{ table_name: 'orders', index_name: 'shared_idx', duplicate_of: 'orig' }],
        unused: [{ table_name: 'orders', index_name: 'shared_idx', index_scans: 0 }],
      },
    });
    const recs = await adviseIndex(runner, sql);
    const drops = recs.filter((r) => r.index === 'shared_idx');
    expect(drops).toHaveLength(1);
    // Higher-priority rationale wins: duplicate is emitted before unused.
    expect(drops[0]?.kind).toBe('drop-duplicate-index');
  });

  it('honours forceTier1 even when HypoPG is present', async () => {
    const { runner, calls } = makeRunner({
      hypopg: true,
      tier1: { missingFk: [{ table_name: 'orders', columns: 'customer_id', constraint_name: 'fk' }] },
    });
    const recs = await adviseIndex(runner, sql, { forceTier1: true });
    expect(recs.every((r) => r.tier === 1)).toBe(true);
    expect(calls.some((c) => c.includes('hypopg_create_index'))).toBe(false);
  });
});
