import { describe, it, expect } from 'vitest';
import { computeChecksum, normalizeSql } from '../src/checksum.js';

describe('normalizeSql', () => {
  it('preserves internal whitespace (no collapsing) — it is integrity-significant', () => {
    expect(normalizeSql('DROP   TABLE\n\tfoo')).toBe('DROP   TABLE\n\tfoo');
  });

  it('trims surrounding whitespace only', () => {
    expect(normalizeSql('  SELECT 1  ')).toBe('SELECT 1');
  });

  it('preserves trailing semicolons (a semicolon is a change)', () => {
    expect(normalizeSql('SELECT 1;')).toBe('SELECT 1;');
    expect(normalizeSql('  SELECT 1 ; ;  ')).toBe('SELECT 1 ; ;');
  });

  it('preserves semicolons between statements', () => {
    expect(normalizeSql('SELECT 1;  SELECT 2;')).toBe('SELECT 1;  SELECT 2;');
  });
});

describe('computeChecksum', () => {
  it('is a 64-char lowercase hex sha256 digest', () => {
    const sum = computeChecksum('SELECT 1');
    expect(sum).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is deterministic for identical input', () => {
    expect(computeChecksum('ALTER TABLE t ADD COLUMN c int')).toBe(
      computeChecksum('ALTER TABLE t ADD COLUMN c int'),
    );
  });

  it('is sensitive to internal whitespace differences (integrity, not equivalence)', () => {
    expect(computeChecksum('DROP   TABLE\nfoo')).not.toBe(computeChecksum('DROP TABLE foo'));
  });

  it('is sensitive to trailing semicolons', () => {
    expect(computeChecksum('DROP TABLE foo;')).not.toBe(computeChecksum('DROP TABLE foo'));
    expect(computeChecksum('DROP TABLE foo ;;')).not.toBe(computeChecksum('DROP TABLE foo'));
  });

  it('differs for semantically different SQL', () => {
    expect(computeChecksum('DROP TABLE a')).not.toBe(computeChecksum('DROP TABLE b'));
  });

  it('distinguishes statement order (internal semicolons matter)', () => {
    expect(computeChecksum('SELECT 1; SELECT 2')).not.toBe(computeChecksum('SELECT 2; SELECT 1'));
  });

  // F1: whitespace inside string literals / quoted identifiers is a SEMANTIC change
  // and must NOT be collapsed away — otherwise a tampered proposal hashes identically
  // and passes the "unmodified" check.
  it('distinguishes whitespace inside a single-quoted literal (tamper detection)', () => {
    expect(computeChecksum("SET ROLE 'read  only'")).not.toBe(
      computeChecksum("SET ROLE 'read only'"),
    );
  });

  it('distinguishes whitespace inside a double-quoted identifier (tamper detection)', () => {
    expect(computeChecksum('CREATE TABLE "a  b" (id int)')).not.toBe(
      computeChecksum('CREATE TABLE "a b" (id int)'),
    );
  });

  it('is identical for byte-identical SQL', () => {
    expect(computeChecksum("SET ROLE 'read only'")).toBe(computeChecksum("SET ROLE 'read only'"));
  });
});
