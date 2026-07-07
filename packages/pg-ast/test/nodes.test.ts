// packages/pg-ast/test/nodes.test.ts
import { describe, it, expect } from 'vitest';
import { parse } from 'libpg-query';
import type { Node } from 'libpg-query';
import {
  nodeTag,
  isDropStmt,
  isAlterTableStmt,
  isAlterTableCmd,
  isIndexStmt,
  isRenameStmt,
  isCreateStmt,
  isTruncateStmt,
  isInsertStmt,
  isUpdateStmt,
} from '../src/nodes.js';

async function firstStmtNode(sql: string): Promise<Node> {
  const result = await parse(sql);
  const raw = result.stmts?.[0];
  if (!raw?.stmt) throw new Error('expected a parsed statement');
  return raw.stmt;
}

describe('nodeTag', () => {
  it('returns the sole tag key of a tagged AST node', async () => {
    const node = await firstStmtNode('DROP TABLE foo;');
    expect(nodeTag(node)).toBe('DropStmt');
  });

  it('throws on a node with no keys', () => {
    expect(() => nodeTag({} as Node)).toThrow(/tagged AST node/);
  });
});

describe('isDropStmt', () => {
  it('narrows DROP TABLE', async () => {
    const node = await firstStmtNode('DROP TABLE foo;');
    expect(isDropStmt(node)).toBe(true);
    if (isDropStmt(node)) {
      expect(node.DropStmt.removeType).toBe('OBJECT_TABLE');
    }
  });

  it('rejects non-drop statements', async () => {
    const node = await firstStmtNode('SELECT 1;');
    expect(isDropStmt(node)).toBe(false);
  });

  it('returns false for undefined', () => {
    expect(isDropStmt(undefined)).toBe(false);
  });
});

describe('isAlterTableStmt / isAlterTableCmd', () => {
  it('narrows ALTER TABLE and its sub-commands', async () => {
    const node = await firstStmtNode('ALTER TABLE bar ADD COLUMN baz int;');
    expect(isAlterTableStmt(node)).toBe(true);
    if (isAlterTableStmt(node)) {
      const cmd = node.AlterTableStmt.cmds?.[0];
      expect(isAlterTableCmd(cmd)).toBe(true);
      if (isAlterTableCmd(cmd)) {
        expect(cmd.AlterTableCmd.subtype).toBe('AT_AddColumn');
      }
    }
  });
});

describe('isIndexStmt', () => {
  it('narrows CREATE INDEX and exposes concurrent when set', async () => {
    const plain = await firstStmtNode('CREATE INDEX idx1 ON t(a);');
    expect(isIndexStmt(plain)).toBe(true);
    if (isIndexStmt(plain)) {
      expect(plain.IndexStmt.idxname).toBe('idx1');
      expect(plain.IndexStmt.concurrent).toBeUndefined();
    }

    const concurrent = await firstStmtNode('CREATE INDEX CONCURRENTLY idx2 ON t(a);');
    if (isIndexStmt(concurrent)) {
      expect(concurrent.IndexStmt.concurrent).toBe(true);
    }
  });
});

describe('isRenameStmt', () => {
  it('narrows ALTER TABLE ... RENAME TO', async () => {
    const node = await firstStmtNode('ALTER TABLE foo RENAME TO bar;');
    expect(isRenameStmt(node)).toBe(true);
    if (isRenameStmt(node)) {
      expect(node.RenameStmt.newname).toBe('bar');
    }
  });

  it('narrows ALTER TABLE ... RENAME COLUMN', async () => {
    const node = await firstStmtNode('ALTER TABLE foo RENAME COLUMN a TO b;');
    expect(isRenameStmt(node)).toBe(true);
    if (isRenameStmt(node)) {
      expect(node.RenameStmt.subname).toBe('a');
      expect(node.RenameStmt.newname).toBe('b');
    }
  });
});

describe('isCreateStmt', () => {
  it('narrows CREATE TABLE', async () => {
    const node = await firstStmtNode('CREATE TABLE t (id int);');
    expect(isCreateStmt(node)).toBe(true);
  });
});

describe('isTruncateStmt', () => {
  it('narrows TRUNCATE and reports CASCADE via behavior', async () => {
    const plain = await firstStmtNode('TRUNCATE foo;');
    if (isTruncateStmt(plain)) {
      expect(plain.TruncateStmt.behavior).toBe('DROP_RESTRICT');
    } else {
      throw new Error('expected TruncateStmt');
    }

    const cascade = await firstStmtNode('TRUNCATE foo CASCADE;');
    if (isTruncateStmt(cascade)) {
      expect(cascade.TruncateStmt.behavior).toBe('DROP_CASCADE');
    } else {
      throw new Error('expected TruncateStmt');
    }
  });
});

describe('isInsertStmt / isUpdateStmt', () => {
  it('narrows INSERT and UPDATE', async () => {
    const insert = await firstStmtNode('INSERT INTO t (a) VALUES (1);');
    expect(isInsertStmt(insert)).toBe(true);

    const update = await firstStmtNode('UPDATE t SET a = 1;');
    expect(isUpdateStmt(update)).toBe(true);
    expect(isInsertStmt(update)).toBe(false);
  });
});
