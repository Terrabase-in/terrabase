import { describe, it, expect, beforeAll } from 'vitest';

// Ensure no DB is configured before the bridge captures config at import time.
beforeAll(() => {
  delete process.env['TERRABASE_DATABASE_URL'];
});

describe('bridge', () => {
  it('flags DROP TABLE as a block verdict via the real analyzer', async () => {
    const { analyzeSql } = await import('../src/main/bridge');
    const report = await analyzeSql('DROP TABLE users;');
    expect(report.verdict).toBe('block');
    expect(report.ok).toBe(false);
    expect(report.diagnostics.some((d) => d.ruleId === 'ban-drop-table')).toBe(true);
  });

  it('respects pgVersion and in-transaction options', async () => {
    const { analyzeSql } = await import('../src/main/bridge');
    const report = await analyzeSql(
      'ALTER TABLE orders ADD COLUMN email text UNIQUE;',
      { pgVersion: 16, inTransaction: true },
    );
    // Inline ADD COLUMN ... UNIQUE is a locking hazard: warn, not silently ok.
    expect(report.verdict).toBe('warn');
  });

  it('propose() mints a proposalId, approval token, and checksum', async () => {
    const { propose } = await import('../src/main/bridge');
    const p = await propose('DROP TABLE users;');
    expect(p.proposalId).toMatch(/[0-9a-f-]{36}/);
    expect(p.approvalToken).toMatch(/[0-9a-f-]{36}/);
    expect(p.checksum.length).toBeGreaterThan(0);
    expect(p.report.verdict).toBe('block');
  });

  it('getConfig() reports no database when unconfigured', async () => {
    const { getConfig } = await import('../src/main/bridge');
    expect(getConfig().databaseUrl).toBeNull();
  });

  it('database-backed calls degrade to a typed NO_DATABASE result', async () => {
    const { testConnection, listLedger } = await import('../src/main/bridge');
    const conn = await testConnection();
    const ledger = await listLedger();
    expect(conn).toEqual({ ok: false, code: 'NO_DATABASE', message: expect.any(String) });
    expect(ledger.ok).toBe(false);
  });
});
