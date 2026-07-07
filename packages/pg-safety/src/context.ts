import type { Diagnostic, Severity } from '@terrabase-v2/core';
import type { Node, ParsedStatement, AlterTableCmd } from '@terrabase-v2/pg-ast';
import { isAlterTableStmt, isAlterTableCmd, isCreateStmt } from '@terrabase-v2/pg-ast';

/**
 * The payload type of a tagged AST node, derived from `Node` itself so the type
 * stays portable (referencing only `@terrabase-v2/pg-ast`, not the transitive
 * `@pgsql/types` where these interfaces originate).
 */
type PayloadOf<K extends string> = Node extends infer N
  ? N extends Record<K, infer V>
    ? V
    : never
  : never;
type ColumnDefNode = PayloadOf<'ColumnDef'>;
type ConstraintNode = PayloadOf<'Constraint'>;

/** Everything a rule needs to judge a single statement of a migration. */
export interface RuleContext {
  /** This statement's AST node. */
  node: Node;
  /** This statement's source text. */
  sql: string;
  statementIndex: number;
  pgVersion: number;
  /** Whether this statement runs inside a transaction (option, refined by BEGIN/COMMIT). */
  inTransaction: boolean;
  /** All statements of the migration — for the few migration-level rules. */
  statements: readonly ParsedStatement[];
}

export interface Rule {
  id: string;
  title: string;
  severity: Severity;
  check(ctx: RuleContext): Diagnostic[];
}

/** A single detection: always carries a concrete safe-rewrite `suggestion`. */
export interface RuleHit {
  message: string;
  suggestion: string;
}

interface RuleSpec {
  id: string;
  title: string;
  severity: Severity;
  detect(ctx: RuleContext): RuleHit | RuleHit[] | undefined;
}

/** Build a {@link Rule} whose diagnostics inherit id/title/severity and always carry a suggestion. */
export function defineRule(spec: RuleSpec): Rule {
  return {
    id: spec.id,
    title: spec.title,
    severity: spec.severity,
    check(ctx) {
      const hit = spec.detect(ctx);
      if (hit === undefined) return [];
      const hits = Array.isArray(hit) ? hit : [hit];
      return hits.map((h) => ({
        ruleId: spec.id,
        severity: spec.severity,
        title: spec.title,
        message: h.message,
        statementIndex: ctx.statementIndex,
        suggestion: h.suggestion,
      }));
    },
  };
}

// --- AST accessors (typed via Node's tagged-union narrowing; no external type imports) ---

/** The `TransactionStmtKind` of a node, if it is a `TransactionStmt`. */
export function transactionKind(node: Node): string | undefined {
  return 'TransactionStmt' in node ? node.TransactionStmt.kind : undefined;
}

/** The GUC name of a `SET` statement (e.g. `lock_timeout`), if the node is one. */
export function variableSetName(node: Node): string | undefined {
  return 'VariableSetStmt' in node ? node.VariableSetStmt.name : undefined;
}

/** The `AlterTableCmd` payloads of an `ALTER TABLE` node (empty for other nodes). */
export function alterCmds(node: Node): AlterTableCmd[] {
  if (!isAlterTableStmt(node)) return [];
  const out: AlterTableCmd[] = [];
  for (const cmd of node.AlterTableStmt.cmds ?? []) {
    if (isAlterTableCmd(cmd)) out.push(cmd.AlterTableCmd);
  }
  return out;
}

/** The `ColumnDef` payload of a node (an ALTER cmd `def` or a CREATE `tableElt`), if it is one. */
export function columnDefOf(node: Node | undefined): ColumnDefNode | undefined {
  return node !== undefined && 'ColumnDef' in node ? node.ColumnDef : undefined;
}

/** The `Constraint` payload of a node, if it is one. */
export function constraintOf(node: Node | undefined): ConstraintNode | undefined {
  return node !== undefined && 'Constraint' in node ? node.Constraint : undefined;
}

/** Every `ColumnDef` introduced by a statement: CREATE TABLE columns + ADD/ALTER COLUMN defs. */
export function columnDefsIn(node: Node): ColumnDefNode[] {
  const out: ColumnDefNode[] = [];
  if (isCreateStmt(node)) {
    for (const el of node.CreateStmt.tableElts ?? []) {
      const cd = columnDefOf(el);
      if (cd !== undefined) out.push(cd);
    }
  }
  for (const cmd of alterCmds(node)) {
    if (cmd.subtype === 'AT_AddColumn' || cmd.subtype === 'AT_AlterColumnType') {
      const cd = columnDefOf(cmd.def);
      if (cd !== undefined) out.push(cd);
    }
  }
  return out;
}

/** The dotted type-name components of a column, e.g. `['pg_catalog', 'int8']`. */
export function typeNameSvals(colDef: ColumnDefNode): string[] {
  const out: string[] = [];
  for (const n of colDef.typeName?.names ?? []) {
    if ('String' in n && n.String.sval !== undefined) out.push(n.String.sval);
  }
  return out;
}

/** The base (last) type-name component of a column, e.g. `int8` for `pg_catalog.int8`. */
export function baseTypeName(colDef: ColumnDefNode): string | undefined {
  const names = typeNameSvals(colDef);
  return names[names.length - 1];
}

/** True when the column's type carries a length/precision modifier, e.g. `varchar(20)`. */
export function hasTypmods(colDef: ColumnDefNode): boolean {
  return (colDef.typeName?.typmods?.length ?? 0) > 0;
}

/** The `Constraint` payloads directly attached to a column definition. */
export function columnConstraints(colDef: ColumnDefNode): ConstraintNode[] {
  const out: ConstraintNode[] = [];
  for (const c of colDef.constraints ?? []) {
    const con = constraintOf(c);
    if (con !== undefined) out.push(con);
  }
  return out;
}

/**
 * Every inline `Constraint` written on a column added by an `ADD COLUMN` command
 * (e.g. `ADD COLUMN c text UNIQUE`). libpg_query nests these on the new
 * `ColumnDef`, not in a separate `AT_AddConstraint`, so locking rules must scan
 * them too.
 */
export function addColumnConstraints(node: Node): ConstraintNode[] {
  const out: ConstraintNode[] = [];
  for (const cmd of alterCmds(node)) {
    if (cmd.subtype !== 'AT_AddColumn') continue;
    const cd = columnDefOf(cmd.def);
    if (cd !== undefined) out.push(...columnConstraints(cd));
  }
  return out;
}

/** Type names that Postgres expands to a NOT NULL column with a `nextval()` default. */
export const SERIAL_TYPES = new Set([
  'serial',
  'bigserial',
  'smallserial',
  'serial2',
  'serial4',
  'serial8',
]);
