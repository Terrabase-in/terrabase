import { describe, it, expect } from 'vitest';
import { expectRule, ruleIds } from './helpers.js';

describe('backward-incompatibility rules (warn)', () => {
  it('renaming-table fires on RENAME TO, not on RENAME COLUMN', async () => {
    await expectRule('ALTER TABLE users RENAME TO members;', 'renaming-table', 'warn');
    expect(await ruleIds('ALTER TABLE users RENAME COLUMN email TO email_address;')).not.toContain(
      'renaming-table',
    );
  });

  it('renaming-column fires on RENAME COLUMN, not on RENAME TO', async () => {
    await expectRule(
      'ALTER TABLE users RENAME COLUMN email TO email_address;',
      'renaming-column',
      'warn',
    );
    expect(await ruleIds('ALTER TABLE users RENAME TO members;')).not.toContain('renaming-column');
  });
});
