import type { SafetyReport, Severity } from '@terrabase-v2/core';

export type { SafetyReport } from '@terrabase-v2/core';
export type { ActivityRecord } from '@terrabase-v2/core';
export type Verdict = Severity | 'ok';

export interface AnalyzeOpts {
  pgVersion?: number;
  inTransaction?: boolean;
}

export interface Proposal {
  proposalId: string;
  approvalToken: string;
  sql: string;
  checksum: string;
  report: SafetyReport;
}

export interface DraftResult {
  sql: string;
  rationale?: string;
}

/** Non-secret view of the runtime config, safe to show in the UI. */
export interface ConfigView {
  /** Redacted DSN (password masked), or null when no database is configured. */
  databaseUrl: string | null;
  pgVersion: number;
  readOnly: boolean;
  ollamaHost: string;
  ollamaModel: string;
}

export interface LedgerEntry {
  id: string;
  verdict: string;
  status: string;
  checksum: string;
  appliedAt: string | null;
}

/** Result envelope for database-backed calls, so the UI can degrade gracefully. */
export type DbResult<T> = { ok: true; data: T } | { ok: false; code: string; message: string };

/** A discovered database. Passwords never cross to the renderer — only `id` does. */
export interface DbEntry {
  /** Opaque, stable id (host:port/database). Pass to `connect()`. */
  id: string;
  label: string;
  host: string;
  port: number;
  database: string;
  user: string;
  /** Where it was found. */
  source: 'env' | 'compose' | 'server';
  /** Config file it came from (relative to home), or null for server-enumerated. */
  file: string | null;
  /** Server reachable and this database present. */
  live: boolean;
  /** Host is remote (not on this machine); never auto-probed during a scan. */
  remote: boolean;
}

/** Databases grouped by the project (directory) they were discovered in. */
export interface ProjectGroup {
  name: string;
  /** Path relative to home, e.g. `aix/terrabase`. */
  path: string;
  databases: DbEntry[];
}

export interface ServerProbe {
  host: string;
  port: number;
  reachable: boolean;
  version: string | null;
  databaseCount: number;
}

export interface DiscoverResult {
  projects: ProjectGroup[];
  servers: ServerProbe[];
  scanned: { dirs: number; files: number; elapsedMs: number; truncated: boolean };
}

/** The currently selected live connection. */
export interface ActiveConnection {
  id: string;
  label: string;
  database: string;
  host: string;
  port: number;
  version: string | null;
}

/** The typed surface exposed on `window.terrabase` via the preload contextBridge. */
export interface TerrabaseApi {
  getConfig(): Promise<ConfigView>;
  analyze(sql: string, opts?: AnalyzeOpts): Promise<SafetyReport>;
  propose(sql: string, opts?: AnalyzeOpts): Promise<Proposal>;
  testConnection(): Promise<DbResult<{ version: string }>>;
  listLedger(): Promise<DbResult<LedgerEntry[]>>;
  /** Scan the filesystem + probe servers for databases. Root defaults to home. */
  discover(root?: string): Promise<DiscoverResult>;
  /** Select a discovered database as the active connection. */
  connect(id: string): Promise<DbResult<ActiveConnection>>;
  /** The active connection, or null when none is selected. */
  activeConnection(): Promise<ActiveConnection | null>;
  /** Draft SQL from a natural-language intent via the advisory LLM. */
  draft(intent: string, pgVersion?: number): Promise<DraftResult>;
  /** Read recent intelligence-layer activity (newest-first). */
  listActivity(): Promise<import('@terrabase-v2/core').ActivityRecord[]>;
}
