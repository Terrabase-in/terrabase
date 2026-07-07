import { describe, it, expect } from 'vitest';
import { expectRule, ruleIds } from './helpers.js';

describe('destructive rules (block)', () => {
  it('ban-drop-table fires on DROP TABLE, not on DROP INDEX', async () => {
    await expectRule('DROP TABLE users;', 'ban-drop-table', 'block');
    expect(await ruleIds('DROP INDEX idx;')).not.toContain('ban-drop-table');
  });

  it('ban-drop-column fires on ALTER TABLE ... DROP COLUMN', async () => {
    await expectRule('ALTER TABLE users DROP COLUMN email;', 'ban-drop-column', 'block');
    expect(await ruleIds('ALTER TABLE users ADD COLUMN email text;')).not.toContain('ban-drop-column');
  });

  it('ban-drop-schema fires on DROP SCHEMA', async () => {
    await expectRule('DROP SCHEMA analytics CASCADE;', 'ban-drop-schema', 'block');
    expect(await ruleIds('DROP TABLE users;')).not.toContain('ban-drop-schema');
  });

  it('ban-drop-database fires on DROP DATABASE', async () => {
    await expectRule('DROP DATABASE app;', 'ban-drop-database', 'block');
  });

  it('ban-truncate fires on TRUNCATE and notes CASCADE', async () => {
    await expectRule('TRUNCATE users;', 'ban-truncate', 'block');
    const cascade = await expectRule('TRUNCATE users CASCADE;', 'ban-truncate', 'block');
    expect(cascade.message.toLowerCase()).toContain('cascade');
  });

  it('ban-drop-constraint fires on DROP CONSTRAINT', async () => {
    await expectRule('ALTER TABLE users DROP CONSTRAINT users_pkey;', 'ban-drop-constraint', 'block');
  });

  it('ban-drop-not-null fires on DROP NOT NULL', async () => {
    await expectRule('ALTER TABLE users ALTER COLUMN email DROP NOT NULL;', 'ban-drop-not-null', 'block');
    expect(await ruleIds('ALTER TABLE users ALTER COLUMN email SET NOT NULL;')).not.toContain(
      'ban-drop-not-null',
    );
  });

  it('leaves a plain SELECT clean of destructive findings', async () => {
    expect(await ruleIds('SELECT 1;')).toEqual([]);
  });
});
