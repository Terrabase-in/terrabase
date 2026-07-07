import type { SafetyReport, TerrabaseConfig } from '@terrabase-v2/core';
import { LEDGER_INSERT_COLUMNS, type SqlExecutor } from '@terrabase-v2/pg-migrate';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

/** Concatenate the text of a tool result's content blocks. */
export function textOf(r: CallToolResult): string {
  return r.content.map((c) => (c.type === 'text' ? c.text : '')).join('');
}

export interface RecordedQuery {
  text: string;
  params: unknown[] | undefined;
}

export interface RecordingOptions {
  /** Return an Error to make the query at `index` (0-based) throw — simulates a DB failure. */
  failOn?: (text: string, index: number) => Error | undefined;
}

/**
 * A fake {@link SqlExecutor} that records every query and simulates
 * `INSERT ... RETURNING *` by zipping the params back into a ledger row (plus a
 * `proposed_at`). Lets the apply orchestration be asserted exactly, offline.
 * Mirrors the recording executor pg-migrate tests use.
 */
export class RecordingExecutor implements SqlExecutor {
  readonly calls: RecordedQuery[] = [];
  private readonly failOn: RecordingOptions['failOn'];

  constructor(opts: RecordingOptions = {}) {
    this.failOn = opts.failOn;
  }

  query(text: string, params?: unknown[]): Promise<{ rows: unknown[] }> {
    const index = this.calls.length;
    this.calls.push({ text, params });
    const failure = this.failOn?.(text, index);
    if (failure) return Promise.reject(failure);
    if (/RETURNING/i.test(text) && params) {
      return Promise.resolve({ rows: [synthesizeReturningRow(params)] });
    }
    return Promise.resolve({ rows: [] });
  }

  get texts(): string[] {
    return this.calls.map((c) => c.text);
  }
}

function synthesizeReturningRow(params: unknown[]): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  LEDGER_INSERT_COLUMNS.forEach((col, i) => {
    row[col] = params[i];
  });
  row['proposed_at'] = new Date();
  return row;
}

/** Build a minimal valid SafetyReport for a given verdict. */
export function makeReport(verdict: SafetyReport['verdict']): SafetyReport {
  return { ok: verdict !== 'block', verdict, diagnostics: [], statementCount: 1 };
}

/** A default config; override any field for a specific test. */
export function makeConfig(overrides: Partial<TerrabaseConfig> = {}): TerrabaseConfig {
  return {
    databaseUrl: undefined,
    pgVersion: 16,
    ollamaHost: 'http://127.0.0.1:11434',
    ollamaModel: 'qwen2.5-coder:7b',
    readOnly: false,
    lockTimeoutMs: 5000,
    statementTimeoutMs: 60000,
    ...overrides,
  };
}

/**
 * Refuse any DSN that is not a throwaway testcontainers target. Makes it
 * impossible for an apply test to touch the configured/production database.
 */
export function ephemeralOnly(dsn: string): string {
  const configured = process.env['TERRABASE_DATABASE_URL'];
  if (configured && dsn === configured) {
    throw new Error('ephemeralOnly: refusing to run apply against TERRABASE_DATABASE_URL');
  }
  let url: URL;
  try {
    url = new URL(dsn);
  } catch {
    throw new Error('ephemeralOnly: unparseable DSN');
  }
  const localHosts = new Set(['localhost', '127.0.0.1', '::1']);
  if (!localHosts.has(url.hostname)) {
    throw new Error(`ephemeralOnly: non-local host ${url.hostname}`);
  }
  if (url.port === '' || url.port === '5432') {
    throw new Error('ephemeralOnly: refusing default port 5432 (looks non-ephemeral)');
  }
  return dsn;
}
