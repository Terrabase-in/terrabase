import { describe, it, expect } from 'vitest';
import type { QueryRunner } from '@terrabase-v2/pg-advisor';
import { adviseIndexTool } from '../src/tools/advise-index.js';
import { createProposalStore } from '../src/proposals.js';
import { makeConfig, textOf } from './helpers.js';

describe('advise_index', () => {
  it('no runner → NO_DATABASE', async () => {
    const r = await adviseIndexTool(
      { sql: 'SELECT * FROM t WHERE a = 1' },
      { config: makeConfig(), proposals: createProposalStore() },
    );
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('NO_DATABASE');
  });

  it('degrades to Tier-1 when HypoPG is absent and returns candidate columns', async () => {
    // HypoPG check + every catalog query return no rows → Tier-1 with no recs.
    const runner: QueryRunner = async () => ({ rows: [] });
    const r = await adviseIndexTool(
      { sql: 'SELECT * FROM users u WHERE u.email = $1' },
      { config: makeConfig(), proposals: createProposalStore(), runner },
    );
    expect(r.isError).toBeUndefined();
    const sc = r.structuredContent as {
      recommendations: unknown[];
      candidates: Array<{ column: string }>;
    };
    expect(sc.recommendations).toEqual([]);
    expect(sc.candidates.some((c) => c.column === 'email')).toBe(true);
  });
});
