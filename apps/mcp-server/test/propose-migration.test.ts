import { describe, it, expect } from 'vitest';
import { computeChecksum } from '@terrabase-v2/pg-migrate';
import type { LlmClient } from '@terrabase-v2/llm';
import { proposeMigrationTool } from '../src/tools/propose-migration.js';
import { createProposalStore } from '../src/proposals.js';
import { makeConfig, textOf } from './helpers.js';

type ProposeOut = {
  proposalId: string;
  sql: string;
  report: { ok: boolean; verdict: string };
  approvalToken: string;
};

describe('propose_migration', () => {
  it('propose(sql) analyzes, stores and returns the report + a per-proposal token', async () => {
    const proposals = createProposalStore();
    const sql = 'CREATE TABLE t (id int)';
    const r = await proposeMigrationTool({ sql }, { config: makeConfig(), proposals });

    expect(r.isError).toBeUndefined();
    const sc = r.structuredContent as ProposeOut;
    expect(sc.sql).toBe(sql);
    expect(sc.report.ok).toBe(true);
    expect(sc.approvalToken).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-/);

    const stored = proposals.get(sc.proposalId);
    expect(stored?.checksum).toBe(computeChecksum(sql));
    expect(stored?.approvalToken).toBe(sc.approvalToken);
    expect(stored?.sql).toBe(sql);
  });

  it('propose(intent) with no LLM → NO_LLM error telling the caller to pass sql', async () => {
    const r = await proposeMigrationTool(
      { intent: 'add an email column to users' },
      { config: makeConfig(), proposals: createProposalStore() },
    );
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('NO_LLM');
    expect(textOf(r)).toMatch(/sql/i);
  });

  it('propose(intent) with an LLM drafts, analyzes and stores', async () => {
    const proposals = createProposalStore();
    const llm = {
      generateStructured: async () => ({ sql: 'CREATE INDEX CONCURRENTLY idx ON users (email)' }),
    } as unknown as LlmClient;
    const r = await proposeMigrationTool({ intent: 'index email' }, { config: makeConfig(), proposals, llm });

    expect(r.isError).toBeUndefined();
    const sc = r.structuredContent as ProposeOut;
    expect(sc.sql).toContain('CREATE INDEX');
    expect(proposals.has(sc.proposalId)).toBe(true);
  });

  it('propose with empty sql → PARSE_ERROR (not a crash)', async () => {
    const r = await proposeMigrationTool(
      { sql: '' },
      { config: makeConfig(), proposals: createProposalStore() },
    );
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('PARSE_ERROR');
  });

  it('propose with unparseable sql → PARSE_ERROR', async () => {
    const r = await proposeMigrationTool(
      { sql: 'this is definitely not sql at all' },
      { config: makeConfig(), proposals: createProposalStore() },
    );
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('PARSE_ERROR');
  });

  it('requires exactly one of intent|sql', async () => {
    const both = await proposeMigrationTool(
      { intent: 'x', sql: 'CREATE TABLE t (id int)' },
      { config: makeConfig(), proposals: createProposalStore() },
    );
    expect(both.isError).toBe(true);
    expect(textOf(both)).toContain('VALIDATION_ERROR');

    const neither = await proposeMigrationTool(
      {},
      { config: makeConfig(), proposals: createProposalStore() },
    );
    expect(neither.isError).toBe(true);
    expect(textOf(neither)).toContain('VALIDATION_ERROR');
  });
});
