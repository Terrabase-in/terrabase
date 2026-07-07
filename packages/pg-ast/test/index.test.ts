// packages/pg-ast/test/index.test.ts
import { describe, it, expect } from 'vitest';
import {
  parseStatements,
  isDropStmt,
  isAlterTableStmt,
  isAlterTableCmd,
  isCreateStmt,
  walk,
  findAll,
  nodeTag,
} from '../src/index.js';

describe('pg-ast public API', () => {
  it('parses a multi-statement migration and lets callers narrow + walk each node', async () => {
    const sql = `
      CREATE TABLE users (id int);
      ALTER TABLE users ADD COLUMN email text;
      DROP TABLE IF EXISTS legacy_users CASCADE;
    `;
    const stmts = await parseStatements(sql);
    expect(stmts).toHaveLength(3);

    expect(isCreateStmt(stmts[0]?.node)).toBe(true);
    expect(nodeTag(stmts[0]!.node)).toBe('CreateStmt');

    const alter = stmts[1]?.node;
    expect(isAlterTableStmt(alter)).toBe(true);
    if (isAlterTableStmt(alter)) {
      const cmd = alter.AlterTableStmt.cmds?.[0];
      expect(isAlterTableCmd(cmd)).toBe(true);
      if (isAlterTableCmd(cmd)) {
        expect(cmd.AlterTableCmd.subtype).toBe('AT_AddColumn');
      }
    }

    expect(isDropStmt(stmts[2]?.node)).toBe(true);
    if (isDropStmt(stmts[2]?.node)) {
      expect(stmts[2]?.node.DropStmt.behavior).toBe('DROP_CASCADE');
    }

    const columnNames = findAll(alter, 'ColumnDef');
    expect(columnNames).toEqual([
      expect.objectContaining({ colname: 'email' }),
    ]);

    let tagCount = 0;
    walk(stmts[0]?.node, () => {
      tagCount += 1;
    });
    expect(tagCount).toBeGreaterThan(0);
  });
});
