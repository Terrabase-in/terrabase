import { describe, it, expect } from 'vitest';
import { analyze, analyzeStatements } from '../src/analyze.js';
import { parseStatements } from '@terrabase-v2/pg-ast';

describe('analyze engine', () => {
  it('reports ok for a benign statement', async () => {
    const report = await analyze('SELECT 1;');
    expect(report.ok).toBe(true);
    expect(report.verdict).toBe('ok');
    expect(report.statementCount).toBe(1);
    expect(report.diagnostics).toEqual([]);
  });

  it('counts every statement in a multi-statement migration', async () => {
    const report = await analyze('SELECT 1; SELECT 2; SELECT 3;');
    expect(report.statementCount).toBe(3);
    expect(report.ok).toBe(true);
  });

  it('threads pgVersion and inTransaction options', async () => {
    const report = await analyze('SELECT 1;', { pgVersion: 12, inTransaction: false });
    expect(report.ok).toBe(true);
  });

  it('exposes a synchronous core over already-parsed statements', async () => {
    const stmts = await parseStatements('SELECT 1;');
    const report = analyzeStatements(stmts);
    expect(report.statementCount).toBe(1);
  });
});
