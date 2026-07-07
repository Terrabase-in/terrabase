import { describe, it, expect } from 'vitest';
import type { QueryRunner } from '@terrabase-v2/pg-advisor';
import { explainQueryTool } from '../src/tools/explain-query.js';
import { createProposalStore } from '../src/proposals.js';
import { makeConfig, textOf } from './helpers.js';

const seqScanPlan = [
  {
    Plan: {
      'Node Type': 'Seq Scan',
      'Relation Name': 'big',
      'Total Cost': 12345,
      'Plan Rows': 50000,
      'Startup Cost': 0,
    },
  },
];

type ExplainOut = { plan: { 'Node Type': string }; problems: Array<{ nodeType: string }> };

describe('explain_query', () => {
  it('no runner → NO_DATABASE', async () => {
    const r = await explainQueryTool(
      { sql: 'SELECT 1' },
      { config: makeConfig(), proposals: createProposalStore() },
    );
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('NO_DATABASE');
  });

  it('parses a fixture plan and flags a large seq scan', async () => {
    const calls: string[] = [];
    const runner: QueryRunner = async (text) => {
      calls.push(text);
      return { rows: [{ 'QUERY PLAN': seqScanPlan }] };
    };
    const r = await explainQueryTool(
      { sql: 'SELECT * FROM big' },
      { config: makeConfig(), proposals: createProposalStore(), runner },
    );
    expect(r.isError).toBeUndefined();
    expect(calls).toEqual(['EXPLAIN (FORMAT JSON) SELECT * FROM big']);
    const sc = r.structuredContent as ExplainOut;
    expect(sc.plan['Node Type']).toBe('Seq Scan');
    expect(sc.problems.length).toBeGreaterThanOrEqual(1);
    expect(sc.problems[0]?.nodeType).toBe('Seq Scan');
  });

  it('analyze:true executes inside a rolled-back transaction', async () => {
    const calls: string[] = [];
    const runner: QueryRunner = async (text) => {
      calls.push(text);
      return text.startsWith('EXPLAIN') ? { rows: [{ 'QUERY PLAN': seqScanPlan }] } : { rows: [] };
    };
    const r = await explainQueryTool(
      { sql: 'UPDATE big SET x = 1', analyze: true },
      { config: makeConfig(), proposals: createProposalStore(), runner },
    );
    expect(r.isError).toBeUndefined();
    expect(calls[0]).toBe('BEGIN');
    expect(calls[1]).toBe('EXPLAIN (FORMAT JSON, ANALYZE, BUFFERS) UPDATE big SET x = 1');
    expect(calls[2]).toBe('ROLLBACK');
  });
});
