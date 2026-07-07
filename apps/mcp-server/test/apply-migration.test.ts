import { describe, it, expect } from 'vitest';
import type { SafetyReport } from '@terrabase-v2/core';
import { computeChecksum } from '@terrabase-v2/pg-migrate';
import { applyMigrationTool } from '../src/tools/apply-migration.js';
import { createProposalStore, type ProposalStore, type StoredProposal } from '../src/proposals.js';
import { makeConfig, makeReport, textOf, RecordingExecutor } from './helpers.js';

const SQL = 'CREATE TABLE t (id int)';
const ID = 'prop-1';

function storeWith(
  verdict: SafetyReport['verdict'],
  token = 'good-token',
): { proposals: ProposalStore; id: string } {
  const proposals = createProposalStore();
  const proposal: StoredProposal = {
    sql: SQL,
    report: makeReport(verdict),
    checksum: computeChecksum(SQL),
    approvalToken: token,
    pgVersion: 16,
  };
  proposals.put(ID, proposal);
  return { proposals, id: ID };
}

type ApplyOut = { status: string; verdict: string; proposalId: string };

describe('apply_migration — lookup & integrity', () => {
  it('unknown proposal id → PROPOSAL_NOT_FOUND, no writes', async () => {
    const exec = new RecordingExecutor();
    const r = await applyMigrationTool(
      { proposalId: 'nope', approvalToken: 't' },
      { config: makeConfig(), proposals: createProposalStore(), executor: exec },
    );
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('PROPOSAL_NOT_FOUND');
    expect(exec.calls).toHaveLength(0);
  });

  it('tampered checksum → PROPOSAL_MODIFIED, no writes', async () => {
    const proposals = createProposalStore();
    proposals.put(ID, {
      sql: SQL,
      report: makeReport('ok'),
      checksum: 'not-the-real-checksum',
      approvalToken: 'good-token',
      pgVersion: 16,
    });
    const exec = new RecordingExecutor();
    const r = await applyMigrationTool(
      { proposalId: ID, approvalToken: 'good-token' },
      { config: makeConfig(), proposals, executor: exec },
    );
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('PROPOSAL_MODIFIED');
    expect(exec.calls).toHaveLength(0);
  });

  it('no executor → NO_DATABASE', async () => {
    const { proposals, id } = storeWith('ok');
    const r = await applyMigrationTool(
      { proposalId: id, approvalToken: 'good-token' },
      { config: makeConfig(), proposals },
    );
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('NO_DATABASE');
  });
});

describe('apply_migration — approval gate truth table', () => {
  it('ok verdict applies (no token needed) and runs BEGIN…COMMIT + ledger insert', async () => {
    const { proposals, id } = storeWith('ok');
    const exec = new RecordingExecutor();
    const r = await applyMigrationTool(
      { proposalId: id, approvalToken: 'good-token' },
      { config: makeConfig(), proposals, executor: exec },
    );
    expect(r.isError).toBeUndefined();
    const sc = r.structuredContent as ApplyOut;
    expect(sc.status).toBe('applied');
    expect(exec.texts).toContain('BEGIN');
    expect(exec.texts).toContain('COMMIT');
    expect(exec.texts.some((t) => /RETURNING/i.test(t))).toBe(true);
  });

  it('info verdict applies', async () => {
    const { proposals, id } = storeWith('info');
    const exec = new RecordingExecutor();
    const r = await applyMigrationTool(
      { proposalId: id, approvalToken: 'good-token' },
      { config: makeConfig(), proposals, executor: exec },
    );
    expect(r.isError).toBeUndefined();
    expect((r.structuredContent as ApplyOut).status).toBe('applied');
  });

  it('warn applies with the correct approval token', async () => {
    const { proposals, id } = storeWith('warn', 'good-token');
    const exec = new RecordingExecutor();
    const r = await applyMigrationTool(
      { proposalId: id, approvalToken: 'good-token' },
      { config: makeConfig(), proposals, executor: exec },
    );
    expect(r.isError).toBeUndefined();
    expect((r.structuredContent as ApplyOut).status).toBe('applied');
  });

  it('warn with a wrong token → APPROVAL_REQUIRED, no writes', async () => {
    const { proposals, id } = storeWith('warn', 'good-token');
    const exec = new RecordingExecutor();
    const r = await applyMigrationTool(
      { proposalId: id, approvalToken: 'WRONG-token' },
      { config: makeConfig(), proposals, executor: exec },
    );
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('APPROVAL_REQUIRED');
    expect(exec.calls).toHaveLength(0);
  });

  it('block without force → BLOCKED_BY_SAFETY, no writes', async () => {
    const { proposals, id } = storeWith('block', 'good-token');
    const exec = new RecordingExecutor();
    const r = await applyMigrationTool(
      { proposalId: id, approvalToken: 'good-token' },
      { config: makeConfig(), proposals, executor: exec },
    );
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('BLOCKED_BY_SAFETY');
    expect(exec.calls).toHaveLength(0);
  });

  it('block with force and the correct token applies', async () => {
    const { proposals, id } = storeWith('block', 'good-token');
    const exec = new RecordingExecutor();
    const r = await applyMigrationTool(
      { proposalId: id, approvalToken: 'good-token', force: true },
      { config: makeConfig(), proposals, executor: exec },
    );
    expect(r.isError).toBeUndefined();
    expect((r.structuredContent as ApplyOut).status).toBe('applied');
  });

  it('block with force but a wrong token → APPROVAL_REQUIRED, no writes', async () => {
    const { proposals, id } = storeWith('block', 'good-token');
    const exec = new RecordingExecutor();
    const r = await applyMigrationTool(
      { proposalId: id, approvalToken: 'WRONG-token', force: true },
      { config: makeConfig(), proposals, executor: exec },
    );
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('APPROVAL_REQUIRED');
    expect(exec.calls).toHaveLength(0);
  });

  it('read-only server refuses apply → READ_ONLY, no writes', async () => {
    const { proposals, id } = storeWith('ok');
    const exec = new RecordingExecutor();
    const r = await applyMigrationTool(
      { proposalId: id, approvalToken: 'good-token' },
      { config: makeConfig({ readOnly: true }), proposals, executor: exec },
    );
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('READ_ONLY');
    expect(exec.calls).toHaveLength(0);
  });
});
