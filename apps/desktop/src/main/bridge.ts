import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { loadConfig, redactDsn, type TerrabaseConfig } from '@terrabase-v2/core';
import { analyze } from '@terrabase-v2/pg-safety';
import { computeChecksum, LEDGER_TABLE } from '@terrabase-v2/pg-migrate';
import { discover as runDiscovery, type ConnParams } from './discovery';
import { createLlmClient, ollamaChat, draftMigration, type LlmClient } from '@terrabase-v2/llm';
import { readActivity, type ActivityRecord } from '@terrabase-v2/core';
import type {
  ActiveConnection,
  AnalyzeOpts,
  ConfigView,
  DbResult,
  DiscoverResult,
  LedgerEntry,
  Proposal,
  SafetyReport,
} from '../shared/api';
import type { DraftResult } from '../shared/api';

/**
 * The engine bridge: thin, Electron-free wrappers over the `@terrabase-v2/*`
 * packages plus project-aware database discovery, unit-testable in isolation.
 * `main/index.ts` maps IPC channels onto these; nothing here imports `electron`.
 *
 * A connection is either the env-configured DSN (like the MCP server) or a
 * discovered database the user selects at runtime via `connect()`. The selected
 * ("active") connection takes precedence for all database-backed calls.
 */

const config: TerrabaseConfig = loadConfig();

/** In-memory proposal store: proposalId -> Proposal (mirrors the MCP server's store). */
const proposals = new Map<string, Proposal>();

/** id -> connection params from the last discovery pass (secrets stay here). */
let discoveryIndex = new Map<string, ConnParams>();

let envPool: Pool | null | undefined;
let activePool: Pool | null = null;
let activeMeta: ActiveConnection | null = null;

/** The env-configured pool; null when no DSN is configured. */
function getEnvPool(): Pool | null {
  if (envPool !== undefined) return envPool;
  envPool = config.databaseUrl ? new Pool({ connectionString: config.databaseUrl }) : null;
  return envPool;
}

/** The pool to use for DB calls: the selected connection, else the env DSN. */
function currentPool(): Pool | null {
  return activePool ?? getEnvPool();
}

let llmClient: LlmClient | undefined;
/** The advisory LLM client, built lazily from config. */
function getLlm(): LlmClient {
  if (!llmClient) {
    const chat = ollamaChat({ host: config.ollamaHost });
    llmClient = createLlmClient({ chat, model: config.ollamaModel });
  }
  return llmClient;
}

export function getConfig(): ConfigView {
  return {
    databaseUrl: config.databaseUrl ? redactDsn(config.databaseUrl) : null,
    pgVersion: config.pgVersion,
    readOnly: config.readOnly,
    ollamaHost: config.ollamaHost,
    ollamaModel: config.ollamaModel,
  };
}

/** Run the deterministic safety analyzer over `sql`. No database required. */
export async function analyzeSql(sql: string, opts?: AnalyzeOpts): Promise<SafetyReport> {
  return analyze(sql, {
    pgVersion: opts?.pgVersion ?? config.pgVersion,
    inTransaction: opts?.inTransaction ?? true,
  });
}

/** Analyze and mint a proposal (id + approval token), stored for a later apply. */
export async function propose(sql: string, opts?: AnalyzeOpts): Promise<Proposal> {
  const report = await analyzeSql(sql, opts);
  const proposal: Proposal = {
    proposalId: randomUUID(),
    approvalToken: randomUUID(),
    sql,
    checksum: computeChecksum(sql),
    report,
  };
  proposals.set(proposal.proposalId, proposal);
  return proposal;
}

export function getProposal(id: string): Proposal | undefined {
  return proposals.get(id);
}

const NO_DB: DbResult<never> = {
  ok: false,
  code: 'NO_DATABASE',
  message: 'No database selected. Pick one in Databases, or set TERRABASE_DATABASE_URL.',
};

/** Connect and report the server version, or a typed NO_DATABASE result. */
export async function testConnection(): Promise<DbResult<{ version: string }>> {
  const p = currentPool();
  if (!p) return NO_DB;
  try {
    const res = await p.query<{ version: string }>('SELECT version()');
    return { ok: true, data: { version: res.rows[0]?.version ?? 'unknown' } };
  } catch (err) {
    return { ok: false, code: 'DB_ERROR', message: redactDsn(errMessage(err)) };
  }
}

/** Read recent audit-ledger rows, or a typed NO_DATABASE/empty result. */
export async function listLedger(): Promise<DbResult<LedgerEntry[]>> {
  const p = currentPool();
  if (!p) return NO_DB;
  try {
    const res = await p.query<{
      id: string;
      verdict: string;
      status: string;
      checksum: string;
      applied_at: Date | null;
    }>(
      `SELECT id, verdict, status, checksum, applied_at
         FROM ${LEDGER_TABLE}
        ORDER BY proposed_at DESC
        LIMIT 100`,
    );
    return {
      ok: true,
      data: res.rows.map((r) => ({
        id: r.id,
        verdict: r.verdict,
        status: r.status,
        checksum: r.checksum,
        appliedAt: r.applied_at ? r.applied_at.toISOString() : null,
      })),
    };
  } catch (err) {
    return { ok: false, code: 'LEDGER_UNAVAILABLE', message: redactDsn(errMessage(err)) };
  }
}

/** Scan the filesystem + probe servers, remembering the id→params index. */
export async function discover(root?: string): Promise<DiscoverResult> {
  const { result, index } = await runDiscovery(root);
  discoveryIndex = index;
  return result;
}

/** Select a discovered database (by id) as the active connection. */
export async function connect(id: string): Promise<DbResult<ActiveConnection>> {
  const params = discoveryIndex.get(id);
  if (!params) return { ok: false, code: 'UNKNOWN_DB', message: `No discovered database ${id}.` };

  // Try the discovered credentials first, then common local trust-auth fallbacks.
  const ladder: { user: string; password?: string }[] = [
    params.password !== undefined ? { user: params.user, password: params.password } : { user: params.user },
    { user: process.env['USER'] ?? 'postgres' },
    { user: 'postgres' },
  ];

  let lastErr: unknown;
  for (const cred of ladder) {
    const pool = new Pool({
      host: params.host,
      port: params.port,
      database: params.database,
      user: cred.user,
      ...(cred.password !== undefined ? { password: cred.password } : {}),
      connectionTimeoutMillis: 2500,
      max: 2,
    });
    try {
      const res = await pool.query<{ version: string; db: string }>(
        'SELECT version() AS version, current_database() AS db',
      );
      const previous = activePool;
      activePool = pool;
      if (previous) await previous.end().catch(() => undefined);
      activeMeta = {
        id,
        label: params.database,
        database: res.rows[0]?.db ?? params.database,
        host: params.host,
        port: params.port,
        version: res.rows[0]?.version ?? null,
      };
      return { ok: true, data: activeMeta };
    } catch (err) {
      lastErr = err;
      await pool.end().catch(() => undefined);
      // Only worth trying another credential on an auth error; bail on conn failures.
      const code = (err as { code?: string }).code;
      if (code !== '28P01' && code !== '28000') break;
    }
  }
  return { ok: false, code: 'CONNECT_FAILED', message: redactDsn(errMessage(lastErr)) };
}

export function activeConnection(): ActiveConnection | null {
  return activeMeta;
}

/**
 * Draft SQL from a natural-language intent via the advisory LLM. The draft is
 * ADVISORY — the caller re-runs it through analyze() before proposing/applying.
 * Rejects with NoLlmError (Ollama unreachable) or TerrabaseError
 * (LLM_INVALID_OUTPUT); both carry only static, secret-free messages. Callers
 * MUST catch to degrade gracefully — the renderer's draft handler shows an
 * "AI unavailable" state on any rejection.
 * `client` is an injection seam for tests; production uses the lazy default.
 */
export async function draftSql(
  intent: string,
  pgVersion?: number,
  client: LlmClient = getLlm(),
): Promise<DraftResult> {
  const draft = await draftMigration(client, {
    intent,
    pgVersion: pgVersion ?? config.pgVersion,
  });
  return { sql: draft.sql, ...(draft.rationale !== undefined ? { rationale: draft.rationale } : {}) };
}

/** Read recent intelligence-layer activity from the shared log (newest-first). */
export async function listActivity(): Promise<ActivityRecord[]> {
  return readActivity({ limit: 200 });
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
