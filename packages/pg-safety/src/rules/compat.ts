import { isRenameStmt } from '@terrabase-v2/pg-ast';
import { defineRule, type Rule } from '../context.js';

export const compatRules: Rule[] = [
  defineRule({
    id: 'renaming-table',
    title: 'RENAME TABLE',
    severity: 'warn',
    detect(ctx) {
      if (isRenameStmt(ctx.node) && ctx.node.RenameStmt.renameType === 'OBJECT_TABLE') {
        return {
          message:
            'Renaming a table instantly breaks every deployed client still referring to the old name.',
          suggestion:
            'Create a view (or keep the old name as an alias) pointing at the new table, migrate all readers, then drop the old name in a later migration.',
        };
      }
      return undefined;
    },
  }),
  defineRule({
    id: 'renaming-column',
    title: 'RENAME COLUMN',
    severity: 'warn',
    detect(ctx) {
      if (isRenameStmt(ctx.node) && ctx.node.RenameStmt.renameType === 'OBJECT_COLUMN') {
        return {
          message:
            'Renaming a column instantly breaks every deployed client still selecting the old name.',
          suggestion:
            'Add the new column, backfill and dual-write both, migrate readers, then drop the old column — instead of an in-place rename.',
        };
      }
      return undefined;
    },
  }),
];
