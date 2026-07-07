import { describe, it, expect } from 'vitest';
import { expectRule, ruleIds } from './helpers.js';

describe('locking rules (warn)', () => {
  it('require-concurrent-index-creation fires on non-concurrent CREATE INDEX', async () => {
    await expectRule('CREATE INDEX idx ON users (email);', 'require-concurrent-index-creation', 'warn', {
      inTransaction: false,
    });
    expect(
      await ruleIds('CREATE INDEX CONCURRENTLY idx ON users (email);', { inTransaction: false }),
    ).not.toContain('require-concurrent-index-creation');
  });

  it('require-concurrent-index-deletion fires on non-concurrent DROP INDEX', async () => {
    await expectRule('DROP INDEX idx;', 'require-concurrent-index-deletion', 'warn');
    expect(await ruleIds('DROP INDEX CONCURRENTLY idx;')).not.toContain(
      'require-concurrent-index-deletion',
    );
  });

  it('ban-concurrent-index-creation-in-transaction fires only inside a transaction', async () => {
    await expectRule(
      'CREATE INDEX CONCURRENTLY idx ON users (email);',
      'ban-concurrent-index-creation-in-transaction',
      'warn',
      { inTransaction: true },
    );
    expect(
      await ruleIds('CREATE INDEX CONCURRENTLY idx ON users (email);', { inTransaction: false }),
    ).not.toContain('ban-concurrent-index-creation-in-transaction');
  });

  it('disallowed-unique-constraint fires on inline ADD UNIQUE but not on USING INDEX', async () => {
    await expectRule(
      'ALTER TABLE users ADD CONSTRAINT u UNIQUE (email);',
      'disallowed-unique-constraint',
      'warn',
    );
    expect(
      await ruleIds('ALTER TABLE users ADD CONSTRAINT u UNIQUE USING INDEX u_idx;'),
    ).not.toContain('disallowed-unique-constraint');
  });

  it('ban-add-primary-key fires on inline ADD PRIMARY KEY', async () => {
    await expectRule(
      'ALTER TABLE users ADD CONSTRAINT pk PRIMARY KEY (id);',
      'ban-add-primary-key',
      'warn',
    );
  });

  it('constraint-missing-not-valid fires on FK/CHECK without NOT VALID', async () => {
    await expectRule(
      'ALTER TABLE users ADD CONSTRAINT fk FOREIGN KEY (org_id) REFERENCES orgs (id);',
      'constraint-missing-not-valid',
      'warn',
    );
    await expectRule(
      'ALTER TABLE users ADD CONSTRAINT ck CHECK (age > 0);',
      'constraint-missing-not-valid',
      'warn',
    );
    expect(
      await ruleIds(
        'ALTER TABLE users ADD CONSTRAINT fk FOREIGN KEY (org_id) REFERENCES orgs (id) NOT VALID;',
      ),
    ).not.toContain('constraint-missing-not-valid');
  });

  it('inline constraints on ADD COLUMN are flagged like ADD CONSTRAINT (F1)', async () => {
    await expectRule(
      'ALTER TABLE t ADD COLUMN email text UNIQUE;',
      'disallowed-unique-constraint',
      'warn',
    );
    await expectRule('ALTER TABLE t ADD COLUMN id int PRIMARY KEY;', 'ban-add-primary-key', 'warn');
    await expectRule(
      'ALTER TABLE t ADD COLUMN oid int REFERENCES other (id);',
      'constraint-missing-not-valid',
      'warn',
    );
    await expectRule(
      'ALTER TABLE t ADD COLUMN age int CHECK (age > 0);',
      'constraint-missing-not-valid',
      'warn',
    );
    // The already-covered AT_AddConstraint USING INDEX form stays safe (no keys → not flagged).
    expect(
      await ruleIds('ALTER TABLE users ADD CONSTRAINT u UNIQUE USING INDEX u_idx;'),
    ).not.toContain('disallowed-unique-constraint');
    // A plain ADD COLUMN with no constraints stays clear of these locking rules.
    expect(await ruleIds('ALTER TABLE t ADD COLUMN nickname text;')).not.toContain(
      'disallowed-unique-constraint',
    );
  });

  it('ban-add-trigger fires on CREATE TRIGGER', async () => {
    await expectRule(
      'CREATE TRIGGER trg AFTER INSERT ON users FOR EACH ROW EXECUTE FUNCTION audit();',
      'ban-add-trigger',
      'warn',
    );
  });
});
