import { describe, it, expect } from 'vitest';
import { expectRule, ruleIds } from './helpers.js';

describe('hygiene rules (info)', () => {
  it('require-timeout-settings fires when DDL lacks lock/statement timeouts', async () => {
    await expectRule('ALTER TABLE users ADD COLUMN a int;', 'require-timeout-settings', 'info');
    expect(
      await ruleIds(
        "SET lock_timeout = '5s'; SET statement_timeout = '30s'; ALTER TABLE users ADD COLUMN a int;",
      ),
    ).not.toContain('require-timeout-settings');
  });

  it('prefer-robust-stmts fires on missing IF [NOT] EXISTS', async () => {
    await expectRule('CREATE TABLE t (id bigint);', 'prefer-robust-stmts', 'info');
    await expectRule('DROP TABLE users;', 'prefer-robust-stmts', 'info');
    expect(await ruleIds('CREATE TABLE IF NOT EXISTS t (id bigint);')).not.toContain(
      'prefer-robust-stmts',
    );
    expect(await ruleIds('DROP TABLE IF EXISTS users;')).not.toContain('prefer-robust-stmts');
  });

  it('ban-uncommitted-transaction fires on BEGIN without COMMIT', async () => {
    await expectRule(
      'BEGIN; ALTER TABLE users ADD COLUMN a int;',
      'ban-uncommitted-transaction',
      'info',
    );
    expect(
      await ruleIds('BEGIN; ALTER TABLE users ADD COLUMN a int; COMMIT;'),
    ).not.toContain('ban-uncommitted-transaction');
  });

  it('ban-uncommitted-transaction flags a nested BEGIN (F5)', async () => {
    const diag = await expectRule(
      'BEGIN; BEGIN; SELECT 1; COMMIT;',
      'ban-uncommitted-transaction',
      'info',
    );
    expect(diag.message.toLowerCase()).toContain('nest');
    // A single, properly closed transaction is not nested.
    expect(await ruleIds('BEGIN; SELECT 1; COMMIT;')).not.toContain('ban-uncommitted-transaction');
  });

  it('prefer-bigint-over-int fires on int/smallint columns', async () => {
    await expectRule('CREATE TABLE t (id integer);', 'prefer-bigint-over-int', 'info');
    expect(await ruleIds('CREATE TABLE t (id bigint);')).not.toContain('prefer-bigint-over-int');
  });

  it('prefer-identity fires on serial columns', async () => {
    await expectRule('CREATE TABLE t (id serial);', 'prefer-identity', 'info');
    await expectRule('CREATE TABLE t (id bigserial);', 'prefer-identity', 'info');
    expect(
      await ruleIds('CREATE TABLE t (id bigint GENERATED ALWAYS AS IDENTITY);'),
    ).not.toContain('prefer-identity');
  });

  it('prefer-text-field fires on bounded varchar only', async () => {
    await expectRule('CREATE TABLE t (name varchar(255));', 'prefer-text-field', 'info');
    expect(await ruleIds('CREATE TABLE t (name text);')).not.toContain('prefer-text-field');
    expect(await ruleIds('CREATE TABLE t (name varchar);')).not.toContain('prefer-text-field');
  });

  it('prefer-timestamptz fires on timestamp without time zone', async () => {
    await expectRule('CREATE TABLE t (at timestamp);', 'prefer-timestamptz', 'info');
    expect(await ruleIds('CREATE TABLE t (at timestamptz);')).not.toContain('prefer-timestamptz');
  });

  it('ban-char-field fires on char(n)', async () => {
    await expectRule('CREATE TABLE t (code char(2));', 'ban-char-field', 'info');
    expect(await ruleIds('CREATE TABLE t (code text);')).not.toContain('ban-char-field');
  });

  it('ban-create-domain-with-constraint fires on CREATE DOMAIN ... CHECK', async () => {
    await expectRule(
      'CREATE DOMAIN positive AS int CHECK (VALUE > 0);',
      'ban-create-domain-with-constraint',
      'info',
    );
  });

  it('ban-alter-domain-with-add-constraint fires on ALTER DOMAIN ... ADD CONSTRAINT', async () => {
    await expectRule(
      'ALTER DOMAIN positive ADD CONSTRAINT c CHECK (VALUE > 0);',
      'ban-alter-domain-with-add-constraint',
      'info',
    );
  });

  it('ban-dynamic-sql-injection fires on EXECUTE format(...) in a DO block', async () => {
    await expectRule(
      "DO $$ BEGIN EXECUTE format('SELECT * FROM %I', tbl); END $$;",
      'ban-dynamic-sql-injection',
      'info',
    );
    expect(await ruleIds('SELECT 1;')).not.toContain('ban-dynamic-sql-injection');
  });
});
