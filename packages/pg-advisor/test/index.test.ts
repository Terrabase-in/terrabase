import { describe, it, expect } from 'vitest';
import { NoDatabaseError } from '@terrabase-v2/core';
import {
  parseExplain,
  analyzePlan,
  extractCandidates,
  adviseIndex,
} from '../src/index.js';

describe('pg-advisor public API', () => {
  it('parses EXPLAIN JSON and flags a large seq scan end-to-end', () => {
    const tree = parseExplain([
      { Plan: { 'Node Type': 'Seq Scan', 'Relation Name': 'big', 'Total Cost': 9000, 'Plan Rows': 500000 } },
    ]);
    const problems = analyzePlan(tree);
    expect(problems[0]?.nodeType).toBe('Seq Scan');
    expect(problems[0]?.relation).toBe('big');
  });

  it('extracts candidate columns from a query', async () => {
    const cands = await extractCandidates('SELECT * FROM t WHERE t.a = 1 ORDER BY t.b');
    expect(cands).toEqual([
      { table: 't', column: 'a' },
      { table: 't', column: 'b' },
    ]);
  });

  it('re-exports adviseIndex which guards against a missing runner', async () => {
    await expect(adviseIndex(undefined, 'SELECT 1')).rejects.toBeInstanceOf(NoDatabaseError);
  });
});
