import { isDropStmt, isTruncateStmt } from '@terrabase-v2/pg-ast';
import { defineRule, alterCmds, type Rule } from '../context.js';

export const destructiveRules: Rule[] = [
  defineRule({
    id: 'ban-drop-table',
    title: 'DROP TABLE',
    severity: 'block',
    detect(ctx) {
      if (isDropStmt(ctx.node) && ctx.node.DropStmt.removeType === 'OBJECT_TABLE') {
        return {
          message: 'DROP TABLE permanently deletes the table and all of its data.',
          suggestion:
            'Confirm no deployed code references the table, take a verified backup, and drop it in a later migration. Rename to <table>_deprecated first if you need a rollback window; add IF EXISTS for idempotency.',
        };
      }
      return undefined;
    },
  }),
  defineRule({
    id: 'ban-drop-schema',
    title: 'DROP SCHEMA',
    severity: 'block',
    detect(ctx) {
      if (isDropStmt(ctx.node) && ctx.node.DropStmt.removeType === 'OBJECT_SCHEMA') {
        return {
          message:
            'DROP SCHEMA permanently deletes the schema; with CASCADE it also deletes every object it contains.',
          suggestion:
            'Verify the schema is unused, take a backup, and drop contained objects individually so the blast radius is reviewable. Add IF EXISTS for idempotency.',
        };
      }
      return undefined;
    },
  }),
  defineRule({
    id: 'ban-drop-database',
    title: 'DROP DATABASE',
    severity: 'block',
    detect(ctx) {
      if ('DropdbStmt' in ctx.node) {
        return {
          message: 'DROP DATABASE irreversibly deletes the entire database and all of its data.',
          suggestion:
            'Take a verified backup and confirm no service still connects before proceeding; this cannot be rolled back.',
        };
      }
      return undefined;
    },
  }),
  defineRule({
    id: 'ban-truncate',
    title: 'TRUNCATE',
    severity: 'block',
    detect(ctx) {
      if (!isTruncateStmt(ctx.node)) return undefined;
      const cascade = ctx.node.TruncateStmt.behavior === 'DROP_CASCADE';
      const message = cascade
        ? 'TRUNCATE ... CASCADE removes all rows from the table and every table with a foreign key referencing it.'
        : 'TRUNCATE removes all rows from the table and cannot be rolled back once committed.';
      return {
        message,
        suggestion:
          'If clearing data is intended, take a backup first; otherwise use a batched DELETE with an explicit WHERE filter instead of TRUNCATE.',
      };
    },
  }),
  defineRule({
    id: 'ban-drop-column',
    title: 'DROP COLUMN',
    severity: 'block',
    detect(ctx) {
      const cascade = alterCmds(ctx.node).some((cmd) => cmd.subtype === 'AT_DropColumn');
      if (cascade) {
        return {
          message:
            "DROP COLUMN permanently deletes the column's data and breaks any deployed client still selecting it.",
          suggestion:
            'Stop referencing the column everywhere first, then drop it in a later migration. Use ALTER TABLE ... DROP COLUMN IF EXISTS.',
        };
      }
      return undefined;
    },
  }),
  defineRule({
    id: 'ban-drop-constraint',
    title: 'DROP CONSTRAINT',
    severity: 'block',
    detect(ctx) {
      if (alterCmds(ctx.node).some((cmd) => cmd.subtype === 'AT_DropConstraint')) {
        return {
          message:
            'DROP CONSTRAINT removes a data-integrity guarantee (foreign key, check, unique, or primary key).',
          suggestion:
            'Confirm no code depends on the constraint. If you re-add it later, add it as NOT VALID then VALIDATE CONSTRAINT to avoid a blocking full-table scan.',
        };
      }
      return undefined;
    },
  }),
  defineRule({
    id: 'ban-drop-not-null',
    title: 'DROP NOT NULL',
    severity: 'block',
    detect(ctx) {
      if (alterCmds(ctx.node).some((cmd) => cmd.subtype === 'AT_DropNotNull')) {
        return {
          message:
            'DROP NOT NULL allows NULLs in a column that was previously guaranteed non-null, which can break clients that assume a value is always present.',
          suggestion:
            'Confirm every reader tolerates NULL first. To reverse later, add CHECK (col IS NOT NULL) NOT VALID, VALIDATE it, then SET NOT NULL.',
        };
      }
      return undefined;
    },
  }),
];
