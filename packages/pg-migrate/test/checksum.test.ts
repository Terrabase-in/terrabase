import { describe, it, expect } from 'vitest';
import { computeChecksum, normalizeSql } from '../src/checksum.js';

describe('normalizeSql', () => {
  it('collapses internal whitespace runs to a single space', () => {
    expect(normalizeSql('DROP   TABLE\n\tfoo')).toBe('DROP TABLE foo');
  });

  it('trims surrounding whitespace', () => {
    expect(normalizeSql('  SELECT 1  ')).toBe('SELECT 1');
  });

  it('drops one or more trailing semicolons and surrounding space', () => {
    expect(normalizeSql('SELECT 1;')).toBe('SELECT 1');
    expect(normalizeSql('SELECT 1 ; ; ')).toBe('SELECT 1');
  });

  it('preserves semicolons between statements', () => {
    expect(normalizeSql('SELECT 1;  SELECT 2;')).toBe('SELECT 1; SELECT 2');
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

  it('is invariant under whitespace differences', () => {
    expect(computeChecksum('DROP   TABLE\nfoo')).toBe(computeChecksum('DROP TABLE foo'));
  });

  it('is invariant under trailing semicolons', () => {
    expect(computeChecksum('DROP TABLE foo;')).toBe(computeChecksum('DROP TABLE foo'));
    expect(computeChecksum('DROP TABLE foo ;;')).toBe(computeChecksum('DROP TABLE foo'));
  });

  it('differs for semantically different SQL', () => {
    expect(computeChecksum('DROP TABLE a')).not.toBe(computeChecksum('DROP TABLE b'));
  });

  it('distinguishes statement order (internal semicolons matter)', () => {
    expect(computeChecksum('SELECT 1; SELECT 2')).not.toBe(computeChecksum('SELECT 2; SELECT 1'));
  });
});
