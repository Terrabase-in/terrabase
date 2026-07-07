import { describe, it, expect } from 'vitest';
import * as pkg from '../src/index.js';

describe('public API', () => {
  it('exports the ledger, checksum, gate and apply surface', () => {
    for (const name of [
      'computeChecksum',
      'normalizeSql',
      'gate',
      'splitStatements',
      'ledgerDDL',
      'initLedger',
      'insertLedgerRow',
      'applyMigration',
      'MigrationApplyError',
    ] as const) {
      expect(typeof pkg[name]).toBe('function');
    }
    expect(pkg.LEDGER_TABLE).toBe('terrabase_migrations');
    expect(pkg.LedgerRowSchema).toBeDefined();
  });
});
