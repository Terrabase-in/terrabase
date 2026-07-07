// packages/pg-ast/src/index.ts
export type {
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

export {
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
} from './nodes.js';

export { parseStatements, type ParsedStatement } from './parse.js';

export { walk, findAll, type Visitor, type PathSegment } from './walk.js';
