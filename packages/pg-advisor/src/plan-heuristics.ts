import type { PlanNode, PlanTree } from './explain.js';

/** A single problem the plan heuristics flag on one plan node. */
export interface PlanProblem {
  /** The offending node's `Node Type`, e.g. `Seq Scan`. */
  nodeType: string;
  /** The relation involved, when the node names one. */
  relation?: string;
  /** What is wrong, in human terms. */
  message: string;
  /** Concrete remediation guidance. */
  suggestion: string;
}

/** Tunable thresholds for {@link analyzePlan}. */
export interface AnalyzeOptions {
  /** A Seq Scan estimating at least this many rows is flagged. Default 10000. */
  seqScanRowThreshold?: number;
  /** Estimate/actual row ratio (either direction) at or above which a
   * mis-estimate is flagged. Default 10. */
  misestimateRatio?: number;
  /** Absolute row floor: a mis-estimate is only flagged when the larger of
   * planned/actual reaches this many rows, so a high ratio over a handful of
   * rows (planned 1 / actual 12) is treated as noise, not signal. Default 100. */
  misestimateMinRows?: number;
  /** A Nested Loop with at least this `Total Cost` is flagged. Default 100000. */
  nestedLoopCostThreshold?: number;
}

const DEFAULTS: Required<AnalyzeOptions> = {
  seqScanRowThreshold: 10_000,
  misestimateRatio: 10,
  misestimateMinRows: 100,
  nestedLoopCostThreshold: 100_000,
};

function isDiskSort(node: PlanNode): boolean {
  if (node['Sort Space Type'] === 'Disk') return true;
  const method = node['Sort Method'];
  return typeof method === 'string' && /disk|external/i.test(method);
}

function checkNode(node: PlanNode, opts: Required<AnalyzeOptions>, out: PlanProblem[]): void {
  const type = node['Node Type'];
  const relation = node['Relation Name'];

  if (type === 'Seq Scan' && node['Plan Rows'] >= opts.seqScanRowThreshold) {
    out.push({
      nodeType: type,
      ...(relation !== undefined ? { relation } : {}),
      message: `Sequential scan over ~${node['Plan Rows']} rows${
        relation ? ` on "${relation}"` : ''
      }.`,
      suggestion: 'Add an index covering the scan/filter columns to avoid the full-table read.',
    });
  }

  const actual = node['Actual Rows'];
  if (actual !== undefined) {
    const planned = node['Plan Rows'];
    const hi = Math.max(planned, actual);
    const lo = Math.max(1, Math.min(planned, actual));
    if (hi >= opts.misestimateMinRows && hi / lo >= opts.misestimateRatio) {
      out.push({
        nodeType: type,
        ...(relation !== undefined ? { relation } : {}),
        message: `Row-count mis-estimate: planned ${planned}, actual ${actual}.`,
        suggestion: 'Run ANALYZE (or raise statistics targets) so the planner estimates accurately.',
      });
    }
  }

  if (type === 'Sort' && isDiskSort(node)) {
    out.push({
      nodeType: type,
      ...(relation !== undefined ? { relation } : {}),
      message: 'Sort spilled to disk (external merge) instead of sorting in memory.',
      suggestion: 'Raise work_mem for this query, or add an index that provides the sort order.',
    });
  }

  if (type === 'Nested Loop' && node['Total Cost'] >= opts.nestedLoopCostThreshold) {
    out.push({
      nodeType: type,
      ...(relation !== undefined ? { relation } : {}),
      message: `Expensive nested loop (total cost ~${node['Total Cost']}).`,
      suggestion:
        'Add an index on the inner join key, or expect a hash/merge join once rows grow.',
    });
  }
}

/**
 * Walk a plan tree (root plus every nested `Plans[]` child) and return the
 * heuristic problems found: large sequential scans, row-count mis-estimates,
 * on-disk sorts, and costly nested loops. A clean plan yields `[]`.
 */
export function analyzePlan(tree: PlanTree, opts?: AnalyzeOptions): PlanProblem[] {
  const merged: Required<AnalyzeOptions> = { ...DEFAULTS, ...opts };
  const out: PlanProblem[] = [];
  const stack: PlanNode[] = [tree];
  while (stack.length > 0) {
    const node = stack.pop() as PlanNode;
    checkNode(node, merged, out);
    if (node.Plans) stack.push(...node.Plans);
  }
  return out;
}
