import { findAll } from '@terrabase-v2/pg-ast';
import { atLeast } from '@terrabase-v2/core';
import {
  defineRule,
  alterCmds,
  columnDefOf,
  columnConstraints,
  baseTypeName,
  SERIAL_TYPES,
  type Rule,
  type RuleHit,
} from '../context.js';

/**
 * Functions Postgres treats as VOLATILE: a column default calling one rewrites
 * the table even on PG11+. STABLE/IMMUTABLE defaults (now(), upper(), …) do not.
 */
const VOLATILE_FUNCS = new Set([
  'random',
  'gen_random_uuid',
  'uuid_generate_v1',
  'uuid_generate_v4',
  'nextval',
  'clock_timestamp',
  'timeofday',
]);

/** The last (base) name of a libpg_query `FuncCall.funcname`, e.g. `now` for `pg_catalog.now`. */
function funcNameOf(call: unknown): string | undefined {
  if (call === null || typeof call !== 'object') return undefined;
  const funcname = (call as { funcname?: unknown }).funcname;
  if (!Array.isArray(funcname) || funcname.length === 0) return undefined;
  const last: unknown = funcname[funcname.length - 1];
  if (last === null || typeof last !== 'object' || !('String' in last)) return undefined;
  const sval = (last as { String: { sval?: unknown } }).String.sval;
  return typeof sval === 'string' ? sval : undefined;
}

/** True when a default expression calls a known-volatile function (so it rewrites on PG11+). */
function hasVolatileDefault(rawExpr: unknown): boolean {
  if (rawExpr === undefined) return false;
  return findAll(rawExpr, 'FuncCall').some((call) => {
    const name = funcNameOf(call);
    return name !== undefined && VOLATILE_FUNCS.has(name);
  });
}

export const rewriteRules: Rule[] = [
  defineRule({
    id: 'changing-column-type',
    title: 'Change a column type',
    severity: 'warn',
    detect(ctx) {
      if (alterCmds(ctx.node).some((cmd) => cmd.subtype === 'AT_AlterColumnType')) {
        return {
          message:
            'Changing a column type rewrites the whole table (and its indexes) under an ACCESS EXCLUSIVE lock and can break running clients bound to the old type.',
          suggestion:
            'Add a new column of the target type, backfill it in batches, switch reads/writes over, then drop the old column — instead of an in-place type change.',
        };
      }
      return undefined;
    },
  }),
  defineRule({
    id: 'adding-not-nullable-field',
    title: 'SET NOT NULL on an existing column',
    severity: 'warn',
    detect(ctx) {
      if (alterCmds(ctx.node).some((cmd) => cmd.subtype === 'AT_SetNotNull')) {
        return {
          message:
            'SET NOT NULL scans the entire table to verify no NULLs while holding a lock that blocks reads and writes.',
          suggestion:
            'Add CHECK (col IS NOT NULL) NOT VALID, backfill NULLs, VALIDATE the constraint, then SET NOT NULL (PG12+ uses the validated constraint to skip the scan).',
        };
      }
      return undefined;
    },
  }),
  defineRule({
    id: 'adding-field-with-default',
    title: 'ADD COLUMN with a rewriting DEFAULT',
    severity: 'warn',
    detect(ctx) {
      const hits: RuleHit[] = [];
      for (const cmd of alterCmds(ctx.node)) {
        if (cmd.subtype !== 'AT_AddColumn') continue;
        const colDef = columnDefOf(cmd.def);
        if (colDef === undefined) continue;
        // serial/bigserial carry no explicit default in the AST, but expand to
        // NOT NULL + a volatile nextval() default, rewriting the table on every version.
        const base = baseTypeName(colDef);
        if (base !== undefined && SERIAL_TYPES.has(base)) {
          hits.push({
            message: `ADD COLUMN ... ${base} expands to a NOT NULL column with a volatile nextval() default, rewriting the whole table under an ACCESS EXCLUSIVE lock.`,
            suggestion:
              'Add a plain nullable bigint, create a sequence, backfill from it in batches, then attach the DEFAULT (or an identity) — instead of serial in one step.',
          });
          continue;
        }
        const def = columnConstraints(colDef).find((c) => c.contype === 'CONSTR_DEFAULT');
        if (def === undefined) continue;
        const volatile = hasVolatileDefault(def.raw_expr);
        if (!atLeast(ctx.pgVersion, 11)) {
          hits.push({
            message:
              'Before PostgreSQL 11, ADD COLUMN with any DEFAULT rewrites the entire table under an ACCESS EXCLUSIVE lock.',
            suggestion:
              'Add the column without a default, set the default in a separate statement, backfill existing rows in batches, then (if needed) add NOT NULL via a validated CHECK.',
          });
        } else if (volatile) {
          hits.push({
            message:
              'ADD COLUMN with a volatile DEFAULT (a function call such as gen_random_uuid()) rewrites the whole table even on PostgreSQL 11+.',
            suggestion:
              'Add the column with no default, backfill values in batches, then attach the default for new rows — a constant default is safe but a volatile one is not.',
          });
        }
      }
      return hits;
    },
  }),
  defineRule({
    id: 'adding-required-field',
    title: 'ADD non-nullable column',
    severity: 'warn',
    detect(ctx) {
      const hits: RuleHit[] = [];
      for (const cmd of alterCmds(ctx.node)) {
        if (cmd.subtype !== 'AT_AddColumn') continue;
        const colDef = columnDefOf(cmd.def);
        if (colDef === undefined) continue;
        const cons = columnConstraints(colDef);
        const notNull = cons.some((c) => c.contype === 'CONSTR_NOTNULL');
        const hasDefault = cons.some((c) => c.contype === 'CONSTR_DEFAULT');
        if (notNull && !hasDefault) {
          hits.push({
            message:
              'Adding a NOT NULL column without a default fails immediately if the table has any rows.',
            suggestion:
              'Add the column as nullable, backfill it in batches, then enforce NOT NULL via CHECK (col IS NOT NULL) NOT VALID + VALIDATE + SET NOT NULL.',
          });
        }
      }
      return hits;
    },
  }),
  defineRule({
    id: 'ban-add-stored-generated-column',
    title: 'ADD STORED generated column',
    severity: 'warn',
    detect(ctx) {
      const found = alterCmds(ctx.node).some((cmd) => {
        if (cmd.subtype !== 'AT_AddColumn') return false;
        const colDef = columnDefOf(cmd.def);
        return colDef !== undefined && columnConstraints(colDef).some((c) => c.contype === 'CONSTR_GENERATED');
      });
      if (found) {
        return {
          message:
            'Adding a STORED generated column computes and writes the value for every existing row, rewriting the table under an ACCESS EXCLUSIVE lock.',
          suggestion:
            'Add a plain column, backfill the computed value in batches, and maintain it with a trigger or application code, or accept the rewrite during a maintenance window.',
        };
      }
      return undefined;
    },
  }),
  defineRule({
    id: 'ban-add-identity-column',
    title: 'ADD identity column',
    severity: 'warn',
    detect(ctx) {
      const found = alterCmds(ctx.node).some((cmd) => {
        if (cmd.subtype !== 'AT_AddColumn') return false;
        const colDef = columnDefOf(cmd.def);
        return colDef !== undefined && columnConstraints(colDef).some((c) => c.contype === 'CONSTR_IDENTITY');
      });
      if (found) {
        return {
          message:
            'Adding an identity column assigns a value to every existing row, rewriting the table under an ACCESS EXCLUSIVE lock.',
          suggestion:
            'Add a nullable bigint, backfill it in batches from a sequence, then attach the identity/default — rather than adding the identity column in one step.',
        };
      }
      return undefined;
    },
  }),
  defineRule({
    id: 'ban-change-logged',
    title: 'Change table LOGGED/UNLOGGED',
    severity: 'warn',
    detect(ctx) {
      if (alterCmds(ctx.node).some((cmd) => cmd.subtype === 'AT_SetLogged' || cmd.subtype === 'AT_SetUnLogged')) {
        return {
          message:
            'SET LOGGED/UNLOGGED rewrites the entire table (and rewrites WAL) under an ACCESS EXCLUSIVE lock.',
          suggestion:
            'Schedule the change in a maintenance window with a short lock_timeout; for large tables consider recreating the table with the desired persistence and swapping.',
        };
      }
      return undefined;
    },
  }),
  defineRule({
    id: 'ban-change-access-method',
    title: 'Change table access method',
    severity: 'warn',
    detect(ctx) {
      if (alterCmds(ctx.node).some((cmd) => cmd.subtype === 'AT_SetAccessMethod')) {
        return {
          message:
            'SET ACCESS METHOD rewrites the entire table under an ACCESS EXCLUSIVE lock.',
          suggestion:
            'Do this in a maintenance window with a short lock_timeout, or build a new table with the target access method and migrate data in batches.',
        };
      }
      return undefined;
    },
  }),
];
