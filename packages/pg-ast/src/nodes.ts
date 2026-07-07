// packages/pg-ast/src/nodes.ts
import type {
  Node,
  DropStmt,
  AlterTableStmt,
  AlterTableCmd,
  IndexStmt,
  RenameStmt,
  CreateStmt,
  TruncateStmt,
  InsertStmt,
  UpdateStmt,
} from 'libpg-query';

/** A `Node` narrowed to the single-key `{ [K]: V }` shape libpg_query serializes it as. */
type Tagged<K extends string, V> = { [P in K]: V };

/**
 * The sole tag key of a tagged AST node, e.g. `"DropStmt"` for `{ DropStmt: {...} }`.
 * Every `Node`-typed field libpg_query emits has exactly one key; anything else
 * indicates the parser's output shape changed underneath us.
 */
export function nodeTag(node: Node): string {
  const keys = Object.keys(node);
  const tag = keys[0];
  if (keys.length !== 1 || tag === undefined) {
    throw new Error(
      `Expected a tagged AST node with exactly one key, got: ${keys.join(', ') || '(none)'}`,
    );
  }
  return tag;
}

export function isDropStmt(node: Node | undefined): node is Tagged<'DropStmt', DropStmt> {
  return node !== undefined && 'DropStmt' in node;
}

export function isAlterTableStmt(
  node: Node | undefined,
): node is Tagged<'AlterTableStmt', AlterTableStmt> {
  return node !== undefined && 'AlterTableStmt' in node;
}

export function isAlterTableCmd(
  node: Node | undefined,
): node is Tagged<'AlterTableCmd', AlterTableCmd> {
  return node !== undefined && 'AlterTableCmd' in node;
}

export function isIndexStmt(node: Node | undefined): node is Tagged<'IndexStmt', IndexStmt> {
  return node !== undefined && 'IndexStmt' in node;
}

export function isRenameStmt(node: Node | undefined): node is Tagged<'RenameStmt', RenameStmt> {
  return node !== undefined && 'RenameStmt' in node;
}

export function isCreateStmt(node: Node | undefined): node is Tagged<'CreateStmt', CreateStmt> {
  return node !== undefined && 'CreateStmt' in node;
}

export function isTruncateStmt(
  node: Node | undefined,
): node is Tagged<'TruncateStmt', TruncateStmt> {
  return node !== undefined && 'TruncateStmt' in node;
}

export function isInsertStmt(node: Node | undefined): node is Tagged<'InsertStmt', InsertStmt> {
  return node !== undefined && 'InsertStmt' in node;
}

export function isUpdateStmt(node: Node | undefined): node is Tagged<'UpdateStmt', UpdateStmt> {
  return node !== undefined && 'UpdateStmt' in node;
}
