import { describe, it, expect } from 'vitest';
import type { PlanNode } from '../src/explain.js';
import { analyzePlan } from '../src/plan-heuristics.js';

function node(partial: Partial<PlanNode> & { 'Node Type': string }): PlanNode {
  return { 'Total Cost': 0, 'Plan Rows': 0, ...partial };
}

describe('analyzePlan', () => {
  it('flags a Seq Scan on a large relation', () => {
    const tree = node({
      'Node Type': 'Seq Scan',
      'Relation Name': 'orders',
      'Plan Rows': 250000,
      'Total Cost': 5000,
    });
    const problems = analyzePlan(tree);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.nodeType).toBe('Seq Scan');
    expect(problems[0]?.relation).toBe('orders');
    expect(problems[0]?.suggestion).toMatch(/index/i);
  });

  it('does not flag a Seq Scan on a small relation', () => {
    const tree = node({
      'Node Type': 'Seq Scan',
      'Relation Name': 'tiny',
      'Plan Rows': 5,
      'Total Cost': 10,
    });
    expect(analyzePlan(tree)).toEqual([]);
  });

  it('respects a custom seqScanRowThreshold', () => {
    const tree = node({ 'Node Type': 'Seq Scan', 'Relation Name': 't', 'Plan Rows': 500 });
    expect(analyzePlan(tree)).toEqual([]);
    expect(analyzePlan(tree, { seqScanRowThreshold: 100 })).toHaveLength(1);
  });

  it('flags a large row mis-estimate when Actual Rows is present', () => {
    const tree = node({
      'Node Type': 'Index Scan',
      'Relation Name': 'events',
      'Plan Rows': 10,
      'Actual Rows': 50000,
      'Total Cost': 20,
    });
    const problems = analyzePlan(tree);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.message).toMatch(/estimat/i);
  });

  it('does not flag a mis-estimate within the ratio', () => {
    const tree = node({
      'Node Type': 'Index Scan',
      'Plan Rows': 1000,
      'Actual Rows': 1200,
    });
    expect(analyzePlan(tree)).toEqual([]);
  });

  it('does not flag a high-ratio mis-estimate below the absolute row floor', () => {
    // ratio 12 >= 10, but the larger side (12 rows) is tiny — noise, not signal.
    const tree = node({
      'Node Type': 'Index Scan',
      'Plan Rows': 1,
      'Actual Rows': 12,
    });
    expect(analyzePlan(tree)).toEqual([]);
  });

  it('flags a high-ratio mis-estimate once the absolute row floor is met', () => {
    const tree = node({
      'Node Type': 'Index Scan',
      'Relation Name': 'events',
      'Plan Rows': 100,
      'Actual Rows': 5000,
    });
    const problems = analyzePlan(tree);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.message).toMatch(/estimat/i);
  });

  it('does not flag a mis-estimate when Actual Rows is absent (plain EXPLAIN)', () => {
    const tree = node({ 'Node Type': 'Index Scan', 'Plan Rows': 1 });
    expect(analyzePlan(tree)).toEqual([]);
  });

  it('flags an on-disk (external merge) sort', () => {
    const tree = node({
      'Node Type': 'Sort',
      'Sort Space Type': 'Disk',
      'Sort Method': 'external merge  Disk: 24000kB',
      'Total Cost': 900,
    });
    const problems = analyzePlan(tree);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.nodeType).toBe('Sort');
    expect(problems[0]?.suggestion).toMatch(/work_mem|index/i);
  });

  it('does not flag an in-memory sort', () => {
    const tree = node({
      'Node Type': 'Sort',
      'Sort Space Type': 'Memory',
      'Sort Method': 'quicksort  Memory: 25kB',
    });
    expect(analyzePlan(tree)).toEqual([]);
  });

  it('flags a costly nested loop', () => {
    const tree = node({ 'Node Type': 'Nested Loop', 'Total Cost': 500000 });
    const problems = analyzePlan(tree);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.nodeType).toBe('Nested Loop');
  });

  it('walks nested child Plans and aggregates problems from the whole tree', () => {
    const tree = node({
      'Node Type': 'Sort',
      'Sort Space Type': 'Disk',
      'Sort Method': 'external merge  Disk: 1kB',
      Plans: [
        node({ 'Node Type': 'Seq Scan', 'Relation Name': 'big', 'Plan Rows': 999999 }),
      ],
    });
    const problems = analyzePlan(tree);
    expect(problems.map((p) => p.nodeType).sort()).toEqual(['Seq Scan', 'Sort']);
  });

  it('returns [] for a clean plan', () => {
    const tree = node({
      'Node Type': 'Index Scan',
      'Relation Name': 'users',
      'Plan Rows': 1,
      'Actual Rows': 1,
      'Total Cost': 8.3,
    });
    expect(analyzePlan(tree)).toEqual([]);
  });
});
