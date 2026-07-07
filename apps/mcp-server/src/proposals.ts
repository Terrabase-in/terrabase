import type { SafetyReport } from '@terrabase-v2/core';

/**
 * A reviewed-but-not-applied migration held between `propose_migration` and
 * `apply_migration`. Kept in memory for the lifetime of a server session
 * (offline-safe: it needs no database). The `approvalToken` is minted at propose
 * time and bound to this exact proposal, so an approval issued for one proposal
 * cannot be replayed against another.
 */
export interface StoredProposal {
  /** The exact SQL that was analyzed (what `apply` will run). */
  sql: string;
  /** The stored safety verdict — the authority the apply gate consults. */
  report: SafetyReport;
  /** Tamper checksum of `sql`, recorded at propose time. */
  checksum: string;
  /** Per-proposal approval token returned to the caller at propose time. */
  approvalToken: string;
  /** PG major version the analysis assumed. */
  pgVersion: number;
}

/** The two-phase proposal store. A thin, typed wrapper over a `Map`. */
export interface ProposalStore {
  put(id: string, proposal: StoredProposal): void;
  get(id: string): StoredProposal | undefined;
  has(id: string): boolean;
  readonly size: number;
}

/** Create a fresh in-memory proposal store. */
export function createProposalStore(): ProposalStore {
  const map = new Map<string, StoredProposal>();
  return {
    put(id, proposal) {
      map.set(id, proposal);
    },
    get(id) {
      return map.get(id);
    },
    has(id) {
      return map.has(id);
    },
    get size() {
      return map.size;
    },
  };
}
