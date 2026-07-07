// packages/pg-ast/test/walk.test.ts
import { describe, it, expect } from 'vitest';
import { parse } from 'libpg-query';
import type { Node } from 'libpg-query';
import { walk, findAll } from '../src/walk.js';

async function firstStmtNode(sql: string): Promise<Node> {
  const result = await parse(sql);
  const raw = result.stmts?.[0];
  if (!raw?.stmt) throw new Error('expected a parsed statement');
  return raw.stmt;
}

describe('walk', () => {
  it('visits every tagged node depth-first, including nested ones', async () => {
    const node = await firstStmtNode('DROP TABLE foo;');
    const tags: string[] = [];
    walk(node, (tag) => tags.push(tag));
    // DropStmt -> objects[0] List -> items[0] String
    expect(tags).toEqual(['DropStmt', 'List', 'String']);
  });

  it('does not mistake plain (untagged) payload objects like RangeVar for tags', async () => {
    const node = await firstStmtNode('ALTER TABLE bar ADD COLUMN baz int;');
    const tags: string[] = [];
    walk(node, (tag) => tags.push(tag));
    // AlterTableStmt.relation is a RangeVar (4 lowercase keys) — skipped as a tag.
    // AlterTableStmt -> cmds[0] AlterTableCmd -> def ColumnDef -> typeName.names[0..1] String
    expect(tags).toEqual(['AlterTableStmt', 'AlterTableCmd', 'ColumnDef', 'String', 'String']);
  });

  it('records the path to each visited node', async () => {
    const node = await firstStmtNode('DROP TABLE foo;');
    const paths: string[] = [];
    walk(node, (tag, _payload, path) => paths.push(`${path.join('.')}:${tag}`));
    expect(paths[0]).toBe(':DropStmt');
    expect(paths).toContain('DropStmt.objects.0:List');
  });
});

describe('findAll', () => {
  it('finds every nested node of a given tag', async () => {
    const node = await firstStmtNode('ALTER TABLE bar ADD COLUMN baz int;');
    const strings = findAll(node, 'String');
    expect(strings).toEqual([{ sval: 'pg_catalog' }, { sval: 'int4' }]);
  });

  it('returns an empty array when the tag is absent', async () => {
    const node = await firstStmtNode('DROP TABLE foo;');
    expect(findAll(node, 'IndexStmt')).toEqual([]);
  });
});
