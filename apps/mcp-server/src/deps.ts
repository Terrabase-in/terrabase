import type { TerrabaseConfig } from '@terrabase-v2/core';
import type { ActivityRecord } from '@terrabase-v2/core';
import type { SqlExecutor } from '@terrabase-v2/pg-migrate';
import type { QueryRunner } from '@terrabase-v2/pg-advisor';
import type { LlmClient } from '@terrabase-v2/llm';
import type { ProposalStore } from './proposals.js';

/**
 * Everything the five tool handlers need, injected so they can be exercised with
 * fakes (a recording `SqlExecutor`, a canned `QueryRunner`, a fake `LlmClient`,
 * an in-memory proposal store) with zero network/DB/Ollama. `index.ts` wires the
 * concrete implementations built from a `pg.Pool` and `ollamaChat`.
 *
 * The optional collaborators are absent when the corresponding service is not
 * configured, which is how graceful degradation is expressed: a handler that
 * needs a missing collaborator raises the matching typed error.
 */
export interface ToolDeps {
  config: TerrabaseConfig;
  proposals: ProposalStore;
  /** Transactional executor for `apply_migration` (writes + ledger). */
  executor?: SqlExecutor | undefined;
  /** Read-only query runner for `explain_query` / `advise_index`. */
  runner?: QueryRunner | undefined;
  /** Advisory LLM for `propose_migration` with an `intent`. */
  llm?: LlmClient | undefined;
  /** Sink for intelligence-layer activity records. Default: appendActivity. */
  activity?: ((record: ActivityRecord) => void | Promise<void>) | undefined;
  /** Injectable clock so tool tests are deterministic. Default: Date-based ISO. */
  now?: (() => string) | undefined;
}
