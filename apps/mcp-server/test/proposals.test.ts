import { describe, it, expect } from 'vitest';
import type { SafetyReport } from '@terrabase-v2/core';
import { createProposalStore, type StoredProposal } from '../src/proposals.js';

const report: SafetyReport = { ok: true, verdict: 'ok', diagnostics: [], statementCount: 1 };
const sample: StoredProposal = {
  sql: 'CREATE TABLE t (id int)',
  report,
  checksum: 'abc',
  approvalToken: 'tok',
  pgVersion: 16,
};

describe('proposal store', () => {
  it('reports absence before anything is stored', () => {
    const store = createProposalStore();
    expect(store.has('p1')).toBe(false);
    expect(store.get('p1')).toBeUndefined();
    expect(store.size).toBe(0);
  });

  it('stores and retrieves a proposal by id', () => {
    const store = createProposalStore();
    store.put('p1', sample);
    expect(store.has('p1')).toBe(true);
    expect(store.get('p1')).toEqual(sample);
    expect(store.size).toBe(1);
  });

  it('isolates separate store instances', () => {
    const a = createProposalStore();
    const b = createProposalStore();
    a.put('p', sample);
    expect(b.has('p')).toBe(false);
  });
});
