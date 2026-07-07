import { describe, it, expect } from 'vitest';
import { createDbResources, resourcesFromQuery } from '../src/db.js';

describe('createDbResources', () => {
  it('returns undefined when no database url is configured (offline-safe)', async () => {
    await expect(createDbResources(undefined)).resolves.toBeUndefined();
  });
});

describe('resourcesFromQuery', () => {
  it('binds both an executor and a runner to the same query fn', async () => {
    const calls: Array<[string, unknown[] | undefined]> = [];
    const query = async (text: string, params?: unknown[]) => {
      calls.push([text, params]);
      return { rows: [{ ok: true }] };
    };
    const { executor, runner } = resourcesFromQuery(query);

    const a = await executor.query('BEGIN');
    const b = await runner('EXPLAIN (FORMAT JSON) SELECT 1', [7]);

    expect(a.rows).toEqual([{ ok: true }]);
    expect(b.rows).toEqual([{ ok: true }]);
    expect(calls).toEqual([
      ['BEGIN', undefined],
      ['EXPLAIN (FORMAT JSON) SELECT 1', [7]],
    ]);
  });
});
