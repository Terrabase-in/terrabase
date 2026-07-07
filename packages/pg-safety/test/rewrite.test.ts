import { describe, it, expect } from 'vitest';
import { expectRule, ruleIds } from './helpers.js';

describe('table-rewrite rules (warn)', () => {
  it('changing-column-type fires on ALTER COLUMN TYPE', async () => {
    await expectRule('ALTER TABLE users ALTER COLUMN id TYPE bigint;', 'changing-column-type', 'warn');
  });

  it('adding-not-nullable-field fires on SET NOT NULL', async () => {
    await expectRule(
      'ALTER TABLE users ALTER COLUMN email SET NOT NULL;',
      'adding-not-nullable-field',
      'warn',
    );
  });

  it('adding-field-with-default: any default rewrites pre-11, only volatile on 11+', async () => {
    // Constant default is safe on modern Postgres.
    expect(
      await ruleIds('ALTER TABLE users ADD COLUMN status int DEFAULT 0;', { pgVersion: 16 }),
    ).not.toContain('adding-field-with-default');
    // Constant default still rewrites the table before PG 11.
    await expectRule('ALTER TABLE users ADD COLUMN status int DEFAULT 0;', 'adding-field-with-default', 'warn', {
      pgVersion: 10,
    });
    // Volatile (function-call) default rewrites even on modern Postgres.
    await expectRule(
      'ALTER TABLE users ADD COLUMN uid uuid DEFAULT gen_random_uuid();',
      'adding-field-with-default',
      'warn',
      { pgVersion: 16 },
    );
  });

  it('adding-required-field fires on NOT NULL column without a default', async () => {
    await expectRule('ALTER TABLE users ADD COLUMN email text NOT NULL;', 'adding-required-field', 'warn');
    expect(
      await ruleIds("ALTER TABLE users ADD COLUMN email text NOT NULL DEFAULT '';", { pgVersion: 16 }),
    ).not.toContain('adding-required-field');
  });

  it('ban-add-stored-generated-column fires on STORED generated column', async () => {
    await expectRule(
      'ALTER TABLE users ADD COLUMN c int GENERATED ALWAYS AS (a + 1) STORED;',
      'ban-add-stored-generated-column',
      'warn',
    );
  });

  it('ban-add-identity-column fires on identity column', async () => {
    await expectRule(
      'ALTER TABLE users ADD COLUMN id int GENERATED ALWAYS AS IDENTITY;',
      'ban-add-identity-column',
      'warn',
    );
  });

  it('ban-change-logged fires on SET LOGGED / SET UNLOGGED', async () => {
    await expectRule('ALTER TABLE users SET UNLOGGED;', 'ban-change-logged', 'warn');
    await expectRule('ALTER TABLE users SET LOGGED;', 'ban-change-logged', 'warn');
  });

  it('ban-change-access-method fires on SET ACCESS METHOD', async () => {
    await expectRule('ALTER TABLE users SET ACCESS METHOD heap;', 'ban-change-access-method', 'warn');
  });
});
