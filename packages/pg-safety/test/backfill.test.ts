import { describe, it, expect } from 'vitest';
import { expectRule, ruleIds } from './helpers.js';

describe('backfill rules (warn)', () => {
  it('ban-unbatched-update flags any unbatched UPDATE, not just WHERE-less ones (F4)', async () => {
    // WHERE-less full-table update.
    await expectRule('UPDATE users SET active = true;', 'ban-unbatched-update', 'warn');
    // Full-table backfill WITH a filter but no batching construct — previously slipped through.
    await expectRule(
      'UPDATE t SET x = 1 WHERE created_at < now();',
      'ban-unbatched-update',
      'warn',
    );
    // ctid-range batching is recognised and NOT flagged.
    expect(
      await ruleIds('UPDATE t SET x = 1 WHERE ctid = ANY(ARRAY(SELECT ctid FROM t LIMIT 1000));'),
    ).not.toContain('ban-unbatched-update');
    // A LIMIT anywhere (keyset subquery) also counts as batched.
    expect(
      await ruleIds('UPDATE t SET x = 1 WHERE id IN (SELECT id FROM t LIMIT 1000);'),
    ).not.toContain('ban-unbatched-update');
    // Accepted trade-off: an obviously-tiny WHERE id = 5 update now also warns
    // (a warn-tier advisory, aligned with build.md rule 23).
    expect(await ruleIds('UPDATE users SET active = true WHERE id = 5;')).toContain(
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
