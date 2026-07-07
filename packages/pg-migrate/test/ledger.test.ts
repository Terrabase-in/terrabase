import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  ledgerDDL,
  ledgerInsertSql,
  initLedger,
  insertLedgerRow,
  LedgerRowSchema,
  LEDGER_TABLE,
  LEDGER_INSERT_COLUMNS,
} from '../src/ledger.js';
import { RecordingExecutor, makeReport } from './helpers.js';

describe('ledgerDDL', () => {
  const ddl = ledgerDDL();

  it('creates the ledger table if it does not exist', () => {
    expect(ddl).toContain(`CREATE TABLE IF NOT EXISTS ${LEDGER_TABLE}`);
  });

  it('declares every ledger column', () => {
    for (const col of [
      'id',
      'proposal_id',
      'migration_sql',
      'safety_report',
      'checksum',
      'verdict',
      'status',
      'proposed_at',
      'approved_by',
      'applied_at',
      'error',
    ]) {
      expect(ddl).toContain(col);
    }
  });

  it('uses jsonb for the report and constrains status', () => {
    expect(ddl).toMatch(/safety_report\s+jsonb/);
    expect(ddl).toContain("CHECK (status IN ('proposed', 'applied', 'failed'))");
    expect(ddl).toMatch(/proposed_at\s+timestamptz\s+NOT NULL\s+DEFAULT now\(\)/);
  });
});

describe('ledgerInsertSql', () => {
  it('is a parameterized INSERT with RETURNING and one placeholder per column', () => {
    const sql = ledgerInsertSql();
    expect(sql).toContain(`INSERT INTO ${LEDGER_TABLE}`);
    expect(sql).toContain('RETURNING *');
    expect(sql).toContain(`$${LEDGER_INSERT_COLUMNS.length}`);
    expect(sql).not.toContain(`$${LEDGER_INSERT_COLUMNS.length + 1}`);
  });
});

describe('initLedger', () => {
  it('issues the DDL exactly once', async () => {
    const exec = new RecordingExecutor();
    await initLedger(exec);
    expect(exec.calls).toHaveLength(1);
    expect(exec.calls[0]?.text).toBe(ledgerDDL());
  });
});

describe('insertLedgerRow', () => {
  it('sends params in column order and returns the parsed row', async () => {
    const exec = new RecordingExecutor();
    const id = randomUUID();
    const report = makeReport('warn');
    const appliedAt = new Date();

    const row = await insertLedgerRow(exec, {
      id,
      proposalId: 'prop-1',
      sql: 'DROP TABLE foo',
      report,
      checksum: 'abc',
      verdict: report.verdict,
      status: 'applied',
      approvedBy: 'alice',
      appliedAt,
      error: null,
    });

    expect(exec.calls[0]?.params).toEqual([
      id,
      'prop-1',
      'DROP TABLE foo',
      report,
      'abc',
      'warn',
      'applied',
      'alice',
      appliedAt,
      null,
    ]);

    expect(row.status).toBe('applied');
    expect(row.proposal_id).toBe('prop-1');
    expect(row.approved_by).toBe('alice');
    expect(row.error).toBeNull();
  });
});

describe('LedgerRowSchema', () => {
  it('round-trips a valid persisted row', () => {
    const parsed = LedgerRowSchema.parse({
      id: randomUUID(),
      proposal_id: 'p',
      migration_sql: 'SELECT 1',
      safety_report: makeReport('ok'),
      checksum: 'sum',
      verdict: 'ok',
      status: 'proposed',
      proposed_at: new Date(),
      approved_by: null,
      applied_at: null,
      error: null,
    });
    expect(parsed.verdict).toBe('ok');
    expect(parsed.applied_at).toBeNull();
  });

  it('rejects an unknown status', () => {
    expect(() =>
      LedgerRowSchema.parse({
        id: 'x',
        proposal_id: 'p',
        migration_sql: 's',
        safety_report: makeReport('ok'),
        checksum: 'c',
        verdict: 'ok',
        status: 'bogus',
        proposed_at: new Date(),
        approved_by: null,
        applied_at: null,
        error: null,
      }),
    ).toThrow();
  });
});
