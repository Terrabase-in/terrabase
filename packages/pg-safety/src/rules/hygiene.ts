import { nodeTag, isDropStmt, isIndexStmt, isCreateStmt } from '@terrabase-v2/pg-ast';
import {
  defineRule,
  transactionKind,
  variableSetName,
  columnDefsIn,
  baseTypeName,
  hasTypmods,
  SERIAL_TYPES,
  type Rule,
  type RuleHit,
} from '../context.js';

/** Statement kinds that take table locks and therefore warrant explicit timeouts. */
const DDL_TAGS = new Set([
  'DropStmt',
  'DropdbStmt',
  'AlterTableStmt',
  'IndexStmt',
  'CreateStmt',
  'TruncateStmt',
  'RenameStmt',
  'CreateTrigStmt',
  'CreateDomainStmt',
  'AlterDomainStmt',
]);

function colLabel(name: string | undefined): string {
  return name !== undefined ? `Column "${name}"` : 'A column';
}

export const hygieneRules: Rule[] = [
  defineRule({
    id: 'require-timeout-settings',
    title: 'Missing lock_timeout / statement_timeout',
    severity: 'info',
    detect(ctx) {
      // Migration-level: evaluate once, at the first statement.
      if (ctx.statementIndex !== 0) return undefined;
      let hasDDL = false;
      let hasLockTimeout = false;
      let hasStatementTimeout = false;
      for (const stmt of ctx.statements) {
        if (DDL_TAGS.has(nodeTag(stmt.node))) hasDDL = true;
        const guc = variableSetName(stmt.node);
        if (guc === 'lock_timeout') hasLockTimeout = true;
        else if (guc === 'statement_timeout') hasStatementTimeout = true;
      }
      if (!hasDDL || (hasLockTimeout && hasStatementTimeout)) return undefined;
      const missing = [
        hasLockTimeout ? undefined : 'lock_timeout',
        hasStatementTimeout ? undefined : 'statement_timeout',
      ].filter((x): x is string => x !== undefined);
      return {
        message: `Migration performs schema changes but does not set ${missing.join(' and ')}, so a blocked statement can queue behind (or hold) locks indefinitely.`,
        suggestion:
          "Prefix the migration with SET lock_timeout = '5s'; SET statement_timeout = '30s'; so blocked DDL fails fast instead of stalling traffic.",
      };
    },
  }),
  defineRule({
    id: 'ban-uncommitted-transaction',
    title: 'Uncommitted transaction',
    severity: 'info',
    detect(ctx) {
      const kind = transactionKind(ctx.node);
      if (kind !== 'TRANS_STMT_BEGIN' && kind !== 'TRANS_STMT_START') return undefined;
      const hits: RuleHit[] = [];
      // Nested BEGIN: a prior explicit BEGIN is still open when this one runs.
      let openBefore = false;
      for (const s of ctx.statements.slice(0, ctx.statementIndex)) {
        const k = transactionKind(s.node);
        if (k === 'TRANS_STMT_BEGIN' || k === 'TRANS_STMT_START') openBefore = true;
        else if (k === 'TRANS_STMT_COMMIT' || k === 'TRANS_STMT_ROLLBACK') openBefore = false;
      }
      if (openBefore) {
        hits.push({
          message:
            'This BEGIN opens a transaction while another is already open (a nested BEGIN); Postgres ignores it and issues a warning, so the inner block is not really a transaction.',
          suggestion:
            'Remove the redundant BEGIN, or COMMIT the outer transaction first — a single migration should manage one flat transaction boundary.',
        });
      }
      // Unclosed BEGIN: no COMMIT/ROLLBACK after this one.
      const closed = ctx.statements.slice(ctx.statementIndex + 1).some((s) => {
        const k = transactionKind(s.node);
        return k === 'TRANS_STMT_COMMIT' || k === 'TRANS_STMT_ROLLBACK';
      });
      if (!closed) {
        hits.push({
          message:
            'This migration opens a transaction with BEGIN but never COMMITs (or ROLLBACKs) it.',
          suggestion:
            'Add an explicit COMMIT, or omit BEGIN entirely and let the migration runner manage the transaction boundary.',
        });
      }
      return hits;
    },
  }),
  defineRule({
    id: 'prefer-robust-stmts',
    title: 'Missing IF [NOT] EXISTS',
    severity: 'info',
    detect(ctx) {
      if (isCreateStmt(ctx.node) && ctx.node.CreateStmt.if_not_exists !== true) {
        return {
          message: 'CREATE TABLE without IF NOT EXISTS fails (aborting the migration) if the object already exists.',
          suggestion: 'Add IF NOT EXISTS so the statement is idempotent and safe to re-run.',
        };
      }
      if (isIndexStmt(ctx.node) && ctx.node.IndexStmt.if_not_exists !== true) {
        return {
          message: 'CREATE INDEX without IF NOT EXISTS fails (aborting the migration) if the index already exists.',
          suggestion: 'Add IF NOT EXISTS so the statement is idempotent and safe to re-run.',
        };
      }
      if (isDropStmt(ctx.node) && ctx.node.DropStmt.missing_ok !== true) {
        return {
          message: 'DROP without IF EXISTS fails (aborting the migration) if the object is already gone.',
          suggestion: 'Add IF EXISTS so the statement is idempotent and safe to re-run.',
        };
      }
      if ('DropdbStmt' in ctx.node && ctx.node.DropdbStmt.missing_ok !== true) {
        return {
          message: 'DROP DATABASE without IF EXISTS fails if the database is already gone.',
          suggestion: 'Add IF EXISTS so the statement is idempotent and safe to re-run.',
        };
      }
      return undefined;
    },
  }),
  defineRule({
    id: 'prefer-bigint-over-int',
    title: 'Prefer bigint over int/smallint',
    severity: 'info',
    detect(ctx) {
      const hits: RuleHit[] = [];
      for (const cd of columnDefsIn(ctx.node)) {
        const base = baseTypeName(cd);
        if (base === 'int4' || base === 'int2') {
          hits.push({
            message: `${colLabel(cd.colname)} uses a 32-bit-or-smaller integer type, which can overflow as the table grows.`,
            suggestion: 'Prefer bigint for keys and counters to avoid a painful, locking widening migration later.',
          });
        }
      }
      return hits;
    },
  }),
  defineRule({
    id: 'prefer-identity',
    title: 'Prefer identity over serial',
    severity: 'info',
    detect(ctx) {
      const hits: RuleHit[] = [];
      for (const cd of columnDefsIn(ctx.node)) {
        const base = baseTypeName(cd);
        if (base !== undefined && SERIAL_TYPES.has(base)) {
          hits.push({
            message: `${colLabel(cd.colname)} uses ${base}, whose owned sequence has awkward ownership and permission semantics.`,
            suggestion: 'Prefer GENERATED BY DEFAULT AS IDENTITY, the SQL-standard replacement for serial.',
          });
        }
      }
      return hits;
    },
  }),
  defineRule({
    id: 'prefer-text-field',
    title: 'Prefer text over varchar(n)',
    severity: 'info',
    detect(ctx) {
      const hits: RuleHit[] = [];
      for (const cd of columnDefsIn(ctx.node)) {
        if (baseTypeName(cd) === 'varchar' && hasTypmods(cd)) {
          hits.push({
            message: `${colLabel(cd.colname)} uses varchar(n); changing the length limit later needs an ACCESS EXCLUSIVE lock.`,
            suggestion: 'Prefer unbounded text (add a CHECK on length if you need a bound) so limits change without a table rewrite/lock.',
          });
        }
      }
      return hits;
    },
  }),
  defineRule({
    id: 'prefer-timestamptz',
    title: 'Prefer timestamptz',
    severity: 'info',
    detect(ctx) {
      const hits: RuleHit[] = [];
      for (const cd of columnDefsIn(ctx.node)) {
        if (baseTypeName(cd) === 'timestamp') {
          hits.push({
            message: `${colLabel(cd.colname)} uses timestamp (without time zone), which discards offset information and is ambiguous across zones.`,
            suggestion: 'Prefer timestamptz so values are stored/compared in UTC unambiguously.',
          });
        }
      }
      return hits;
    },
  }),
  defineRule({
    id: 'ban-char-field',
    title: 'Ban char(n)',
    severity: 'info',
    detect(ctx) {
      const hits: RuleHit[] = [];
      for (const cd of columnDefsIn(ctx.node)) {
        if (baseTypeName(cd) === 'bpchar') {
          hits.push({
            message: `${colLabel(cd.colname)} uses char(n), a blank-padded fixed-width type that surprises with trailing spaces and offers no performance benefit.`,
            suggestion: 'Prefer text (or varchar); reserve char only for genuinely fixed-width codes.',
          });
        }
      }
      return hits;
    },
  }),
  defineRule({
    id: 'ban-create-domain-with-constraint',
    title: 'CREATE DOMAIN with a constraint',
    severity: 'info',
    detect(ctx) {
      if ('CreateDomainStmt' in ctx.node && (ctx.node.CreateDomainStmt.constraints?.length ?? 0) > 0) {
        return {
          message:
            'A domain with a CHECK constraint is validated lazily; existing data and future writes can violate it in surprising ways, and altering it later is expensive.',
          suggestion: 'Prefer a plain type with an explicit table-level CHECK constraint you can add NOT VALID then VALIDATE.',
        };
      }
      return undefined;
    },
  }),
  defineRule({
    id: 'ban-alter-domain-with-add-constraint',
    title: 'ALTER DOMAIN ADD CONSTRAINT',
    severity: 'info',
    detect(ctx) {
      if ('AlterDomainStmt' in ctx.node && ctx.node.AlterDomainStmt.subtype === 'C') {
        return {
          message:
            'ALTER DOMAIN ... ADD CONSTRAINT re-validates every column of that domain across all tables, which can be a large, blocking scan.',
          suggestion: 'Prefer table-level CHECK constraints added NOT VALID then VALIDATE, so validation is scoped and non-blocking.',
        };
      }
      return undefined;
    },
  }),
  defineRule({
    id: 'ban-dynamic-sql-injection',
    title: 'Possible SQL injection via dynamic EXECUTE',
    severity: 'info',
    detect(ctx) {
      const tag = nodeTag(ctx.node);
      if (tag !== 'DoStmt' && tag !== 'CreateFunctionStmt') return undefined;
      const body = ctx.sql;
      const dynamic = /\bEXECUTE\b/i.test(body) && (/\bformat\s*\(/i.test(body) || /\|\|/.test(body));
      if (dynamic) {
        return {
          message:
            'Dynamic SQL built with EXECUTE (via format() or string concatenation) can be an injection vector if any interpolated value is attacker-influenced.',
          suggestion:
            'Quote identifiers/literals with format() %I and %L, pass values through EXECUTE ... USING parameters, and never concatenate raw input into the statement.',
        };
      }
      return undefined;
    },
  }),
];
