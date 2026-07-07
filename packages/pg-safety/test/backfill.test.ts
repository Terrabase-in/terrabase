import { describe, it, expect } from 'vitest';
import { expectRule, ruleIds } from './helpers.js';

describe('backfill rules (warn)', () => {
  it('ban-unbatched-update fires on an UPDATE with no WHERE', async () => {
    await expectRule('UPDATE users SET active = true;', 'ban-unbatched-update', 'warn');
    expect(await ruleIds('UPDATE users SET active = true WHERE id = 5;')).not.toContain(
      'ban-unbatched-update',
    );
  });

  it('ban-insert-select-backfill fires on INSERT ... SELECT, not INSERT ... VALUES', async () => {
    await expectRule(
      'INSERT INTO archive (id) SELECT id FROM users;',
      'ban-insert-select-backfill',
      'warn',
    );
    expect(await ruleIds('INSERT INTO archive (id) VALUES (1);')).not.toContain(
      'ban-insert-select-backfill',
    );
  });
});
