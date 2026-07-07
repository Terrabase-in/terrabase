import { isIndexStmt, isDropStmt } from '@terrabase-v2/pg-ast';
import {
  defineRule,
  alterCmds,
  constraintOf,
  addColumnConstraints,
  type Rule,
  type RuleHit,
} from '../context.js';

const UNIQUE_HIT: RuleHit = {
  message:
    'ADD CONSTRAINT ... UNIQUE builds the backing index under an ACCESS EXCLUSIVE lock, blocking writes for the whole build.',
  suggestion:
    'CREATE UNIQUE INDEX CONCURRENTLY first, then ALTER TABLE ... ADD CONSTRAINT ... UNIQUE USING INDEX <index> to attach it without a long lock.',
};

const PRIMARY_KEY_HIT: RuleHit = {
  message:
    'ADD PRIMARY KEY builds a unique index under an ACCESS EXCLUSIVE lock and scans the table to enforce NOT NULL.',
  suggestion:
    'CREATE UNIQUE INDEX CONCURRENTLY on the key column(s), then ADD CONSTRAINT ... PRIMARY KEY USING INDEX <index> to attach it.',
};

function notValidHit(kind: 'foreign key' | 'check'): RuleHit {
  return {
    message: `Adding a ${kind} constraint validates every existing row under a lock that blocks writes for the duration of the scan.`,
    suggestion:
      'Add the constraint with NOT VALID first (fast, metadata-only), then run VALIDATE CONSTRAINT separately (takes only a SHARE UPDATE EXCLUSIVE lock).',
  };
}

export const lockingRules: Rule[] = [
  defineRule({
    id: 'require-concurrent-index-creation',
    title: 'CREATE INDEX without CONCURRENTLY',
    severity: 'warn',
    detect(ctx) {
      if (isIndexStmt(ctx.node) && ctx.node.IndexStmt.concurrent !== true) {
        return {
          message:
            'CREATE INDEX takes a SHARE lock that blocks writes to the table until the index is built.',
          suggestion:
            'Use CREATE INDEX CONCURRENTLY (outside a transaction) so writes are not blocked during the build.',
        };
      }
      return undefined;
    },
  }),
  defineRule({
    id: 'require-concurrent-index-deletion',
    title: 'DROP INDEX without CONCURRENTLY',
    severity: 'warn',
    detect(ctx) {
      if (
        isDropStmt(ctx.node) &&
        ctx.node.DropStmt.removeType === 'OBJECT_INDEX' &&
        ctx.node.DropStmt.concurrent !== true
      ) {
        return {
          message:
            'DROP INDEX takes an ACCESS EXCLUSIVE lock that blocks reads and writes to the table.',
          suggestion: 'Use DROP INDEX CONCURRENTLY (outside a transaction) to avoid blocking traffic.',
        };
      }
      return undefined;
    },
  }),
  defineRule({
    id: 'ban-concurrent-index-creation-in-transaction',
    title: 'CREATE INDEX CONCURRENTLY in a transaction',
    severity: 'warn',
    detect(ctx) {
      if (isIndexStmt(ctx.node) && ctx.node.IndexStmt.concurrent === true && ctx.inTransaction) {
        return {
          message:
            'CREATE INDEX CONCURRENTLY cannot run inside a transaction block; Postgres will reject it.',
          suggestion:
            'Run this statement on its own outside any transaction (many migration runners need a "no transaction" / txmode-none flag for it).',
        };
      }
      return undefined;
    },
  }),
  defineRule({
    id: 'disallowed-unique-constraint',
    title: 'ADD UNIQUE constraint directly',
    severity: 'warn',
    detect(ctx) {
      const hits: RuleHit[] = [];
      for (const cmd of alterCmds(ctx.node)) {
        if (cmd.subtype !== 'AT_AddConstraint') continue;
        const con = constraintOf(cmd.def);
        if (con?.contype === 'CONSTR_UNIQUE' && (con.keys?.length ?? 0) > 0) hits.push(UNIQUE_HIT);
      }
      // Inline `ADD COLUMN c ... UNIQUE` builds the same index under the same lock.
      for (const con of addColumnConstraints(ctx.node)) {
        if (con.contype === 'CONSTR_UNIQUE') hits.push(UNIQUE_HIT);
      }
      return hits;
    },
  }),
  defineRule({
    id: 'ban-add-primary-key',
    title: 'ADD PRIMARY KEY directly',
    severity: 'warn',
    detect(ctx) {
      const hits: RuleHit[] = [];
      for (const cmd of alterCmds(ctx.node)) {
        if (cmd.subtype !== 'AT_AddConstraint') continue;
        const con = constraintOf(cmd.def);
        if (con?.contype === 'CONSTR_PRIMARY' && (con.keys?.length ?? 0) > 0) {
          hits.push(PRIMARY_KEY_HIT);
        }
      }
      // Inline `ADD COLUMN c ... PRIMARY KEY` does the same index build + NOT NULL scan.
      for (const con of addColumnConstraints(ctx.node)) {
        if (con.contype === 'CONSTR_PRIMARY') hits.push(PRIMARY_KEY_HIT);
      }
      return hits;
    },
  }),
  defineRule({
    id: 'constraint-missing-not-valid',
    title: 'ADD FOREIGN KEY / CHECK without NOT VALID',
    severity: 'warn',
    detect(ctx) {
      const hits: RuleHit[] = [];
      const consider = (con: ReturnType<typeof constraintOf>): void => {
        const kind =
          con?.contype === 'CONSTR_FOREIGN'
            ? 'foreign key'
            : con?.contype === 'CONSTR_CHECK'
              ? 'check'
              : undefined;
        if (kind !== undefined && con?.skip_validation !== true) hits.push(notValidHit(kind));
      };
      for (const cmd of alterCmds(ctx.node)) {
        if (cmd.subtype !== 'AT_AddConstraint') continue;
        consider(constraintOf(cmd.def));
      }
      // Inline `ADD COLUMN c ... REFERENCES x` / `CHECK (...)` also validates every existing row
      // (an inline column FK/CHECK cannot be written NOT VALID, so it always scans).
      for (const con of addColumnConstraints(ctx.node)) consider(con);
      return hits;
    },
  }),
  defineRule({
    id: 'ban-add-trigger',
    title: 'ADD trigger to existing table',
    severity: 'warn',
    detect(ctx) {
      if ('CreateTrigStmt' in ctx.node) {
        return {
          message:
            'CREATE TRIGGER takes a SHARE ROW EXCLUSIVE lock on the table, blocking writes (and other DDL) while it is added.',
          suggestion:
            'Add the trigger during a low-traffic window and set a short lock_timeout so it fails fast instead of queueing behind long transactions.',
        };
      }
      return undefined;
    },
  }),
];
