import { describe, it, expect } from 'vitest';
import { TerrabaseError, ReadOnlyError } from '@terrabase-v2/core';
import { applyMigration, MigrationApplyError, type ApplyMigrationArgs } from '../src/apply.js';
import { computeChecksum } from '../src/checksum.js';
import { LEDGER_TABLE } from '../src/ledger.js';
import { RecordingExecutor, makeReport } from './helpers.js';

const SQL = 'CREATE TABLE t (id int);\nCREATE INDEX t_id_idx ON t (id)';

function args(overrides: Partial<ApplyMigrationArgs> = {}): ApplyMigrationArgs {
  return {
    proposalId: 'prop-1',
    sql: SQL,
    expectedChecksum: computeChecksum(SQL),
    report: makeReport('ok'),
    force: false,
    approvedBy: 'alice',
    lockTimeoutMs: 5000,
    statementTimeoutMs: 30000,
    readOnly: false,
    ...overrides,
  };
}

describe('applyMigration — happy path', () => {
  it('runs the exact transactional sequence with the applied row inside the txn', async () => {
    const exec = new RecordingExecutor();
    const row = await applyMigration(exec, args());

    // F4: the applied ledger row is inserted INSIDE the transaction, immediately
    // before COMMIT, so the migration and its audit row commit atomically.
    expect(exec.texts).toEqual([
      'BEGIN',
      "SET LOCAL lock_timeout = '5000ms'",
      "SET LOCAL statement_timeout = '30000ms'",
      'CREATE TABLE t (id int)',
      'CREATE INDEX t_id_idx ON t (id)',
      expect.stringContaining(`INSERT INTO ${LEDGER_TABLE}`),
      'COMMIT',
    ]);

    // COMMIT is the final query; the applied INSERT is the one right before it.
    expect(exec.calls.at(-1)?.text).toBe('COMMIT');
    expect(exec.calls.at(-2)?.text).toContain('RETURNING *');

    expect(row.status).toBe('applied');
    expect(row.proposal_id).toBe('prop-1');
    expect(row.approved_by).toBe('alice');
    expect(row.applied_at).toBeInstanceOf(Date);
    expect(row.error).toBeNull();
  });

  it('honors custom timeout values in the SET LOCAL statements', async () => {
    const exec = new RecordingExecutor();
    await applyMigration(exec, args({ lockTimeoutMs: 1000, statementTimeoutMs: 2000 }));
    expect(exec.texts).toContain("SET LOCAL lock_timeout = '1000ms'");
    expect(exec.texts).toContain("SET LOCAL statement_timeout = '2000ms'");
  });
});

describe('applyMigration — refusals leave no trace', () => {
  it('throws PROPOSAL_MODIFIED and issues no queries on checksum mismatch', async () => {
    const exec = new RecordingExecutor();
    await expect(applyMigration(exec, args({ expectedChecksum: 'not-the-checksum' }))).rejects.toMatchObject(
      { code: 'PROPOSAL_MODIFIED' },
    );
    expect(exec.calls).toHaveLength(0);
  });

  it('throws BLOCKED_BY_SAFETY and issues no queries when block is not forced', async () => {
    const exec = new RecordingExecutor();
    await expect(applyMigration(exec, args({ report: makeReport('block') }))).rejects.toMatchObject({
      code: 'BLOCKED_BY_SAFETY',
    });
    expect(exec.calls).toHaveLength(0);
  });

  it('refuses in read-only mode before any query', async () => {
    const exec = new RecordingExecutor();
    await expect(applyMigration(exec, args({ readOnly: true }))).rejects.toBeInstanceOf(ReadOnlyError);
    expect(exec.calls).toHaveLength(0);
  });

  it('forced block without a token throws APPROVAL_REQUIRED (no queries)', async () => {
    const exec = new RecordingExecutor();
    await expect(
      applyMigration(exec, args({ report: makeReport('block'), force: true })),
    ).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
    expect(exec.calls).toHaveLength(0);
  });

  it('applies a forced block when both force and an approval token are present', async () => {
    const exec = new RecordingExecutor();
    const row = await applyMigration(
      exec,
      args({ report: makeReport('block'), force: true, approvalToken: 'tok' }),
    );
    expect(row.status).toBe('applied');
    expect(exec.texts).toContain('COMMIT');
  });

  it('threads expectedToken: a forced block with a matching token applies (F3)', async () => {
    const exec = new RecordingExecutor();
    const row = await applyMigration(
      exec,
      args({
        report: makeReport('block'),
        force: true,
        approvalToken: 'proposal-42-token',
        expectedToken: 'proposal-42-token',
      }),
    );
    expect(row.status).toBe('applied');
  });

  it('threads expectedToken: a forced block with a non-matching token is refused, no queries (F3)', async () => {
    const exec = new RecordingExecutor();
    await expect(
      applyMigration(
        exec,
        args({
          report: makeReport('block'),
          force: true,
          approvalToken: 'a-token-for-another-proposal',
          expectedToken: 'proposal-42-token',
        }),
      ),
    ).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
    expect(exec.calls).toHaveLength(0);
  });
});

describe('applyMigration — statement failure', () => {
  const SECRET_DSN = 'postgres://user:secretpw@db.internal:5432/app';

  it('rolls back, records a redacted failed row, and throws MigrationApplyError', async () => {
    const failing = Object.assign(new Error(`connection to ${SECRET_DSN} failed`), { code: '08006' });
    const exec = new RecordingExecutor({
      failOn: (text) => (text === 'CREATE INDEX t_id_idx ON t (id)' ? failing : undefined),
    });

    await expect(applyMigration(exec, args())).rejects.toBeInstanceOf(MigrationApplyError);

    // Transaction aborted: ROLLBACK issued, COMMIT never.
    expect(exec.texts).toContain('ROLLBACK');
    expect(exec.texts).not.toContain('COMMIT');

    // A failed ledger row is appended after the rollback.
    const insert = exec.calls.find((c) => c.text.includes('RETURNING *'));
    expect(insert).toBeDefined();
    const params = insert?.params ?? [];
    expect(params[6]).toBe('failed'); // status column
    expect(params[8]).toBeNull(); // applied_at column
    const persistedError = String(params[9]); // error column
    expect(persistedError).not.toContain('secretpw');
    expect(persistedError).toContain('***');
  });

  it('issues BEGIN, the statements, ROLLBACK, then the failed row (never COMMIT) (F4)', async () => {
    const failing = Object.assign(new Error(`boom at ${SECRET_DSN}`), { code: '42P07' });
    const exec = new RecordingExecutor({
      failOn: (text) => (text === 'CREATE INDEX t_id_idx ON t (id)' ? failing : undefined),
    });

    await expect(applyMigration(exec, args())).rejects.toBeInstanceOf(MigrationApplyError);

    // The failed ledger row is written AFTER ROLLBACK (fresh txn), outside the
    // aborted transaction — and COMMIT never runs.
    expect(exec.texts).toEqual([
      'BEGIN',
      "SET LOCAL lock_timeout = '5000ms'",
      "SET LOCAL statement_timeout = '30000ms'",
      'CREATE TABLE t (id int)',
      'CREATE INDEX t_id_idx ON t (id)',
      'ROLLBACK',
      expect.stringContaining(`INSERT INTO ${LEDGER_TABLE}`),
    ]);
    expect(exec.texts).not.toContain('COMMIT');
  });

  it('does not leak the secret in the thrown error and exposes the SQLSTATE', async () => {
    const failing = Object.assign(new Error(`fatal at ${SECRET_DSN}`), { code: '08006' });
    const exec = new RecordingExecutor({ failOn: (text) => (text === 'BEGIN' ? failing : undefined) });

    try {
      await applyMigration(exec, args());
      throw new Error('expected applyMigration to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(MigrationApplyError);
      const applyErr = err as MigrationApplyError;
      expect(applyErr.message).not.toContain('secretpw');
      expect(applyErr.sqlState).toBe('08006');
    }
  });

  it('redacts EVERY DSN when a driver error carries two of them (thrown + ledger)', async () => {
    const DSN_A = 'postgres://alice:passwordAAA@primary.internal:5432/app';
    const DSN_B = 'postgres://bob:passwordBBB@replica.internal:5432/app';
    const failing = Object.assign(
      new Error(`could not connect to ${DSN_A}; failing over to ${DSN_B} also failed`),
      { code: '08006' },
    );
    const exec = new RecordingExecutor({
      failOn: (text) => (text === 'CREATE TABLE t (id int)' ? failing : undefined),
    });

    let thrown: MigrationApplyError | undefined;
    await applyMigration(exec, args()).catch((e: unknown) => {
      thrown = e as MigrationApplyError;
    });

    // The thrown error masks BOTH passwords (relies on core's redactDsn being global).
    expect(thrown).toBeInstanceOf(MigrationApplyError);
    expect(thrown?.message).not.toContain('passwordAAA');
    expect(thrown?.message).not.toContain('passwordBBB');
    expect(thrown?.message).toContain('***');

    // The persisted `failed` ledger row masks both passwords too.
    const insert = exec.calls.find((c) => c.text.includes('RETURNING *'));
    const persistedError = String(insert?.params?.[9]);
    expect(persistedError).not.toContain('passwordAAA');
    expect(persistedError).not.toContain('passwordBBB');
    expect(persistedError).toContain('***');
  });
});

describe('applyMigration — timeout validation (F5)', () => {
  it('rejects lockTimeoutMs = 0 (0 disables the timeout in Postgres) before any query', async () => {
    const exec = new RecordingExecutor();
    await expect(applyMigration(exec, args({ lockTimeoutMs: 0 }))).rejects.toThrow(/positive/i);
    expect(exec.calls).toHaveLength(0);
  });

  it('rejects statementTimeoutMs = 0 before any query', async () => {
    const exec = new RecordingExecutor();
    await expect(applyMigration(exec, args({ statementTimeoutMs: 0 }))).rejects.toThrow(/positive/i);
    expect(exec.calls).toHaveLength(0);
  });

  it('rejects a negative timeout', async () => {
    const exec = new RecordingExecutor();
    await expect(applyMigration(exec, args({ lockTimeoutMs: -1 }))).rejects.toThrow();
    expect(exec.calls).toHaveLength(0);
  });
});

describe('applyMigration — empty migration', () => {
  it('rejects a comment-only migration before opening a transaction', async () => {
    const sql = '-- nothing here';
    const exec = new RecordingExecutor();
    await expect(
      applyMigration(exec, args({ sql, expectedChecksum: computeChecksum(sql) })),
    ).rejects.toBeInstanceOf(TerrabaseError);
    expect(exec.calls).toHaveLength(0);
  });
});
