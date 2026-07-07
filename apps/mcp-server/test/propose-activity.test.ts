import { describe, it, expect } from 'vitest';
import { createLlmClient, type ChatFn } from '@terrabase-v2/llm';
import type { ActivityRecord } from '@terrabase-v2/core';
import { proposeMigrationTool } from '../src/tools/propose-migration.js';
import { createProposalStore } from '../src/proposals.js';
import { makeConfig } from './helpers.js';

function fakeLlm(planJson: object) {
  const chat: ChatFn = () => Promise.resolve({ message: { content: JSON.stringify(planJson) } });
  return createLlmClient({ chat, model: 'fake' });
}

const PLAN = { summary: 'Creates table t.', bestPractices: ['ok'], steps: ['run it'], risks: [] };

describe('propose_migration activity logging', () => {
  it('appends a proposed record with the plan summary when an LLM is present', async () => {
    const records: ActivityRecord[] = [];
    const res = await proposeMigrationTool(
      { sql: 'CREATE TABLE t (id int);' },
      {
        config: makeConfig(),
        proposals: createProposalStore(),
        llm: fakeLlm(PLAN),
        activity: (r) => void records.push(r),
        now: () => '2026-07-08T00:00:00.000Z',
      },
    );

    expect(res.isError).toBeFalsy();
    expect(records).toHaveLength(1);
    expect(records[0]?.tool).toBe('propose_migration');
    expect(records[0]?.status).toBe('proposed');
    expect(records[0]?.summary).toBe('Creates table t.');
    expect(records[0]?.bestPractices).toEqual(['ok']);
    expect(records[0]?.changes.sql).toContain('CREATE TABLE t');
    expect(records[0]?.ts).toBe('2026-07-08T00:00:00.000Z');
  });

  it('still logs (with a rule-based summary) when no LLM is configured', async () => {
    const records: ActivityRecord[] = [];
    await proposeMigrationTool(
      { sql: 'DROP TABLE users;' },
      {
        config: makeConfig(),
        proposals: createProposalStore(),
        activity: (r) => void records.push(r),
        now: () => '2026-07-08T00:00:00.000Z',
      },
    );

    expect(records).toHaveLength(1);
    expect(records[0]?.verdict).toBe('block');
    expect(records[0]?.bestPractices).toEqual([]);
    expect(records[0]?.summary.length).toBeGreaterThan(0);
  });

  it('a failing activity sink does not fail the proposal', async () => {
    const res = await proposeMigrationTool(
      { sql: 'CREATE TABLE t (id int);' },
      {
        config: makeConfig(),
        proposals: createProposalStore(),
        activity: () => {
          throw new Error('disk full');
        },
        now: () => '2026-07-08T00:00:00.000Z',
      },
    );
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toBeDefined();
  });

  it('does nothing extra when no activity sink is injected (back-compat)', async () => {
    const res = await proposeMigrationTool(
      { sql: 'CREATE TABLE t (id int);' },
      { config: makeConfig(), proposals: createProposalStore() },
    );
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toBeDefined();
  });
});
