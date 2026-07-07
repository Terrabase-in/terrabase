import { isUpdateStmt, isInsertStmt, walk, findAll, type Node } from '@terrabase-v2/pg-ast';
import { defineRule, type Rule } from '../context.js';

/** True when any `ColumnRef` in the tree references `ctid` (a ctid-range batching loop). */
function referencesCtid(node: Node): boolean {
  return findAll(node, 'ColumnRef').some((ref) => {
    const fields = (ref as { fields?: unknown }).fields;
    if (!Array.isArray(fields)) return false;
    return fields.some(
      (f) =>
        f !== null &&
        typeof f === 'object' &&
        'String' in f &&
        (f as { String: { sval?: unknown } }).String.sval === 'ctid',
    );
  });
}

/** True when a `limitCount` clause appears anywhere in the tree (a LIMIT-bounded batch). */
function hasLimitCount(node: Node): boolean {
  let found = false;
  walk(node, (_tag, _payload, path) => {
    if (path[path.length - 1] === 'limitCount') found = true;
  });
  return found;
}

export const backfillRules: Rule[] = [
  defineRule({
    id: 'ban-unbatched-update',
    title: 'Unbatched UPDATE',
    severity: 'warn',
    detect(ctx) {
      if (!isUpdateStmt(ctx.node)) return undefined;
      // Batched if it drives off a ctid range or bounds its work with a LIMIT.
      if (referencesCtid(ctx.node) || hasLimitCount(ctx.node)) return undefined;
      return {
        message:
          'This UPDATE appears unbatched: it has no ctid-range or LIMIT batching construct, so it rewrites its whole target set in one transaction, holding row locks and generating bloat/WAL proportional to the row count.',
        suggestion:
          'Backfill in batches — iterate by primary-key or ctid range (a keyset loop with LIMIT), committing between batches — instead of a single table-wide UPDATE.',
      };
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
