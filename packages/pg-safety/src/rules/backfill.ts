import { isUpdateStmt, isInsertStmt } from '@terrabase-v2/pg-ast';
import { defineRule, type Rule } from '../context.js';

export const backfillRules: Rule[] = [
  defineRule({
    id: 'ban-unbatched-update',
    title: 'Unbatched UPDATE',
    severity: 'warn',
    detect(ctx) {
      if (isUpdateStmt(ctx.node) && ctx.node.UpdateStmt.whereClause === undefined) {
        return {
          message:
            'An UPDATE with no WHERE clause rewrites every row in one transaction, holding row locks and generating bloat/WAL proportional to the table size.',
          suggestion:
            'Backfill in batches (e.g. WHERE id BETWEEN ranges or a keyset loop with LIMIT), committing between batches, instead of a single table-wide UPDATE.',
        };
      }
      return undefined;
    },
  }),
  defineRule({
    id: 'ban-insert-select-backfill',
    title: 'Unbatched INSERT ... SELECT',
    severity: 'warn',
    detect(ctx) {
      if (!isInsertStmt(ctx.node)) return undefined;
      const select = ctx.node.InsertStmt.selectStmt;
      const fromClause =
        select !== undefined && 'SelectStmt' in select ? select.SelectStmt.fromClause : undefined;
      if ((fromClause?.length ?? 0) > 0) {
        return {
          message:
            'INSERT ... SELECT reads and inserts the whole source set in one transaction, holding locks and generating bloat/WAL proportional to its size.',
          suggestion:
            'Copy in batches (add a WHERE range or LIMIT/OFFSET keyset loop and commit between batches) instead of a single unbounded INSERT ... SELECT.',
        };
      }
      return undefined;
    },
  }),
];
