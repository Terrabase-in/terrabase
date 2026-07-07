import { describe, it, expect } from 'vitest';
import { TerrabaseError } from '@terrabase-v2/core';
import { parseExplain, PlanNodeSchema } from '../src/explain.js';

// A realistic nested plan modelled on `EXPLAIN (ANALYZE, FORMAT JSON)` output,
// carrying extra keys real plans include (which the schema must tolerate).
const NESTED_PLAN = [
  {
    Plan: {
      'Node Type': 'Sort',
      'Startup Cost': 1200.5,
      'Total Cost': 1250.75,
      'Plan Rows': 5000,
      'Actual Rows': 4998,
      'Actual Total Time': 42.3,
      'Sort Key': ['t1.c'],
      'Sort Method': 'external merge  Disk: 12345kB',
      'Sort Space Type': 'Disk',
      'Sort Space Used': 12345,
      Plans: [
        {
          'Node Type': 'Seq Scan',
          'Parent Relationship': 'Outer',
          'Relation Name': 't1',
          Alias: 't1',
          'Total Cost': 900.0,
          'Plan Rows': 100000,
          'Actual Rows': 5,
        },
      ],
    },
    'Planning Time': 0.21,
    'Execution Time': 44.9,
  },
];

describe('parseExplain', () => {
  it('parses the canonical one-element array form and returns the root Plan node', () => {
    const tree = parseExplain(NESTED_PLAN);
    expect(tree['Node Type']).toBe('Sort');
    expect(tree['Total Cost']).toBe(1250.75);
    expect(tree.Plans?.[0]?.['Node Type']).toBe('Seq Scan');
    expect(tree.Plans?.[0]?.['Relation Name']).toBe('t1');
  });

  it('keeps unknown keys (lenient schema)', () => {
    const tree = parseExplain(NESTED_PLAN);
    expect(tree['Sort Key']).toEqual(['t1.c']);
    expect(tree.Plans?.[0]?.['Parent Relationship']).toBe('Outer');
  });

  it('accepts a bare { Plan } object', () => {
    const tree = parseExplain(NESTED_PLAN[0]);
    expect(tree['Node Type']).toBe('Sort');
  });

  it('accepts a bare plan node', () => {
    const tree = parseExplain(NESTED_PLAN[0]?.Plan);
    expect(tree['Node Type']).toBe('Sort');
  });

  it('parses a JSON string (as node-pg may hand back the QUERY PLAN column)', () => {
    const tree = parseExplain(JSON.stringify(NESTED_PLAN));
    expect(tree['Node Type']).toBe('Sort');
  });

  it('throws TerrabaseError on a non-object input', () => {
    expect(() => parseExplain(42)).toThrow(TerrabaseError);
    expect(() => parseExplain(null)).toThrow(TerrabaseError);
  });

  it('throws TerrabaseError when Node Type is missing', () => {
    expect(() => parseExplain([{ Plan: { 'Total Cost': 1 } }])).toThrow(TerrabaseError);
  });

  it('throws TerrabaseError when a cost is the wrong type', () => {
    expect(() =>
      parseExplain([{ Plan: { 'Node Type': 'Seq Scan', 'Total Cost': 'nope', 'Plan Rows': 1 } }]),
    ).toThrow(TerrabaseError);
  });

  it('surfaces VALIDATION_ERROR as the error code', () => {
    try {
      parseExplain(42);
      throw new Error('expected parseExplain to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(TerrabaseError);
      expect((err as TerrabaseError).code).toBe('VALIDATION_ERROR');
    }
  });

  it('exposes a directly-usable PlanNodeSchema', () => {
    const parsed = PlanNodeSchema.parse(NESTED_PLAN[0]?.Plan);
    expect(parsed['Node Type']).toBe('Sort');
  });
});
