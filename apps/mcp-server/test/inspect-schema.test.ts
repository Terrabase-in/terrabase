import { describe, it, expect } from 'vitest';
import { inspectSchemaTool } from '../src/tools/inspect-schema.js';
import { createProposalStore } from '../src/proposals.js';
import { makeConfig, textOf } from './helpers.js';

describe('inspect_schema', () => {
  it('returns a NO_DATABASE tool error when no database is configured', async () => {
    const r = await inspectSchemaTool(
      {},
      { config: makeConfig(), proposals: createProposalStore() },
    );
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('NO_DATABASE');
  });
});
