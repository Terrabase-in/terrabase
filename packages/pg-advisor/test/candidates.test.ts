import { describe, it, expect } from 'vitest';
import { extractCandidates } from '../src/candidates.js';
import type { Candidate } from '../src/candidates.js';

function key(c: Candidate): string {
  return `${c.table ?? ''}.${c.column}`;
}

describe('extractCandidates', () => {
  it('collects columns from WHERE, JOIN ON, GROUP BY and ORDER BY', async () => {
    const sql =
      'SELECT * FROM t1 JOIN t2 ON t1.x = t2.y WHERE t1.a = 1 AND t1.b > 2 GROUP BY t1.d ORDER BY t1.c';
    const cands = await extractCandidates(sql);
    const keys = cands.map(key).sort();
    expect(keys).toEqual(['t1.a', 't1.b', 't1.c', 't1.d', 't1.x', 't2.y'].sort());
  });

  it('never includes the target list (SELECT columns / star)', async () => {
    const cands = await extractCandidates('SELECT t1.name, t1.email, * FROM t1 WHERE t1.id = 5');
    expect(cands.map(key)).toEqual(['t1.id']);
  });

  it('captures unqualified columns with an undefined table', async () => {
    const cands = await extractCandidates('SELECT * FROM t WHERE status = 1 ORDER BY created_at');
    expect(cands).toContainEqual({ column: 'status' });
    expect(cands).toContainEqual({ column: 'created_at' });
  });

  it('de-duplicates repeated columns', async () => {
    const cands = await extractCandidates('SELECT * FROM t WHERE a = 1 AND a > 2 AND a < 9');
    expect(cands).toEqual([{ column: 'a' }]);
  });

  it('handles schema-qualified columns (table is the immediate qualifier)', async () => {
    const cands = await extractCandidates('SELECT * FROM public.t WHERE public.t.id = 1');
    expect(cands).toContainEqual({ table: 't', column: 'id' });
  });

  it('collects candidates across multiple statements', async () => {
    const sql = 'SELECT * FROM a WHERE a.x = 1; SELECT * FROM b WHERE b.y = 2;';
    const cands = await extractCandidates(sql);
    expect(cands.map(key).sort()).toEqual(['a.x', 'b.y']);
  });

  it('returns [] for statements with no filterable columns (e.g. DDL)', async () => {
    expect(await extractCandidates('DROP TABLE foo')).toEqual([]);
  });

  it('extracts UPDATE ... WHERE columns too', async () => {
    const cands = await extractCandidates('UPDATE t SET x = 1 WHERE t.tenant_id = 7');
    expect(cands).toContainEqual({ table: 't', column: 'tenant_id' });
  });

  it('does not leak a subquery projection column from a FROM subselect', async () => {
    const cands = await extractCandidates(
      'SELECT * FROM (SELECT secret_col FROM inner_t) s WHERE s.a = 1',
    );
    const cols = cands.map((c) => c.column);
    expect(cols).not.toContain('secret_col');
    expect(cands).toContainEqual({ table: 's', column: 'a' });
  });

  it('does not leak a subquery projection column from a WHERE sublink', async () => {
    const cands = await extractCandidates(
      'SELECT * FROM t WHERE t.a IN (SELECT u.other_col FROM u WHERE u.b = 5)',
    );
    const cols = cands.map((c) => c.column);
    expect(cols).not.toContain('other_col');
    // the outer filter column is still a candidate
    expect(cands).toContainEqual({ table: 't', column: 'a' });
  });

  it('inspects HAVING clause columns', async () => {
    const cands = await extractCandidates(
      'SELECT customer_id FROM orders GROUP BY customer_id HAVING sum(total) > 100',
    );
    expect(cands).toContainEqual({ column: 'total' });
  });

  it('collects candidates from both sides of a set operation (UNION)', async () => {
    const cands = await extractCandidates(
      'SELECT * FROM a WHERE a.x = 1 UNION SELECT * FROM b WHERE b.y = 2',
    );
    expect(cands.map(key).sort()).toEqual(['a.x', 'b.y']);
  });

  it('collects candidates from a CTE body and the main query', async () => {
    const cands = await extractCandidates(
      'WITH cte AS (SELECT id FROM src WHERE src.flag = 1) SELECT * FROM cte WHERE cte.z = 3',
    );
    const keys = cands.map(key);
    expect(keys).toContain('src.flag');
    expect(keys).toContain('cte.z');
  });
});
