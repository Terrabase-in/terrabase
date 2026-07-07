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

  it('adding-field-with-default: only volatile function defaults rewrite on PG11+ (F2)', async () => {
    // now()/current_timestamp are STABLE — no rewrite on PG11+.
    expect(
      await ruleIds('ALTER TABLE t ADD COLUMN c timestamptz DEFAULT now();', { pgVersion: 16 }),
    ).not.toContain('adding-field-with-default');
    expect(
      await ruleIds('ALTER TABLE t ADD COLUMN c timestamptz DEFAULT current_timestamp;', {
        pgVersion: 16,
      }),
    ).not.toContain('adding-field-with-default');
    // upper() is IMMUTABLE — no rewrite on PG11+.
    expect(
      await ruleIds("ALTER TABLE t ADD COLUMN c text DEFAULT upper('x');", { pgVersion: 16 }),
    ).not.toContain('adding-field-with-default');
    // Volatile defaults still rewrite on PG11+.
    await expectRule(
      'ALTER TABLE t ADD COLUMN uid uuid DEFAULT gen_random_uuid();',
      'adding-field-with-default',
      'warn',
      { pgVersion: 16 },
    );
    await expectRule(
      'ALTER TABLE t ADD COLUMN r float8 DEFAULT random();',
      'adding-field-with-default',
      'warn',
      { pgVersion: 16 },
    );
    // Before PG11 every default rewrites, even a STABLE function default.
    await expectRule(
      'ALTER TABLE t ADD COLUMN c timestamptz DEFAULT now();',
      'adding-field-with-default',
      'warn',
      { pgVersion: 10 },
    );
  });

  it('adding-required-field fires on NOT NULL column without a default', async () => {
    await expectRule('ALTER TABLE users ADD COLUMN email text NOT NULL;', 'adding-required-field', 'warn');
    expect(
      await ruleIds("ALTER TABLE users ADD COLUMN email text NOT NULL DEFAULT '';", { pgVersion: 16 }),
    ).not.toContain('adding-required-field');
  });

  it('adding-field-with-default: serial/bigserial ADD COLUMN rewrites the table (F3)', async () => {
    // serial expands to NOT NULL + a volatile nextval() default → rewrites on every version.
    await expectRule(
      'ALTER TABLE t ADD COLUMN id serial;',
      'adding-field-with-default',
      'warn',
      { pgVersion: 16 },
    );
    await expectRule(
      'ALTER TABLE t ADD COLUMN id bigserial;',
      'adding-field-with-default',
      'warn',
      { pgVersion: 16 },
    );
    // A plain nullable column with no default is safe.
    expect(await ruleIds('ALTER TABLE t ADD COLUMN id int;', { pgVersion: 16 })).not.toContain(
      'adding-field-with-default',
    );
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
