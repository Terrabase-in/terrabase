import type { SqlExecutor } from '../src/executor.js';
import { LEDGER_INSERT_COLUMNS } from '../src/ledger.js';
import type { SafetyReport } from '@terrabase-v2/core';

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
 * `INSERT ... RETURNING *` by zipping params back into a row. Lets the apply
 * orchestration be asserted exactly, offline.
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

  /** Query texts in issue order, for sequence assertions. */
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
