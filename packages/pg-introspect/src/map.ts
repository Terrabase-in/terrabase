import type {
  SchemaModel,
  SchemaEntry,
  TableModel,
  ColumnModel,
  IndexModel,
  ForeignKeyModel,
} from './model.js';

/**
 * `PgStructureLike` — a NARROW structural view of the subset of the `pg-structure`
 * object graph this mapper actually reads. Derived from the installed pg-structure
 * `.d.ts` files (v7.15.3). The real `Db` returned by `pgStructure(...)` is structurally
 * assignable to {@link DbLike}, so the live adapter needs no cast; hand-built fixtures
 * satisfy it too, so the mapper is unit-tested entirely offline.
 *
 * Collections are typed as `readonly T[]`: pg-structure's `IndexableArray` is an `Array`
 * subclass and so is assignable, and plain arrays work as fixtures.
 */

interface NamedLike {
  readonly name: string;
}

export interface TypeLike {
  /** Friendly SQL type name, e.g. `"character varying"`, `"integer"`. */
  readonly name: string;
}

export interface ColumnLike {
  readonly name: string;
  /** `true` when the column is `NOT NULL`. */
  readonly notNull: boolean;
  readonly type: TypeLike;
  /** Declared max length for character/bit types. */
  readonly length?: number | undefined;
  /** Declared precision for numeric/time types. */
  readonly precision?: number | undefined;
  /** Declared scale for numeric types. */
  readonly scale?: number | undefined;
  /** Array dimension; `0` for non-array columns. */
  readonly arrayDimension: number;
  /** Default expression without typecast, as pg-structure exposes it. */
  readonly default: number | boolean | string | null;
}

export interface IndexLike {
  readonly name: string;
  readonly isUnique: boolean;
  readonly columns: readonly NamedLike[];
  /**
   * Columns AND non-column expressions in ordinal order, as pg-structure exposes them:
   * a `Column`-like object per indexed column, a plain string per expression (e.g.
   * `"lower(email)"`). Preferred over {@link columns}, which drops expressions and would
   * misreport an expression index as zero-column. Optional so column-only fixtures suffice.
   */
  readonly columnsAndExpressions?: readonly (NamedLike | string)[] | undefined;
}

export interface PrimaryKeyLike {
  readonly columns: readonly NamedLike[];
}

export interface ForeignKeyLike {
  readonly name: string;
  readonly columns: readonly NamedLike[];
  readonly referencedTable: NamedLike;
  readonly referencedColumns: readonly NamedLike[];
}

export interface TableLike {
  readonly name: string;
  readonly columns: readonly ColumnLike[];
  readonly indexes: readonly IndexLike[];
  readonly primaryKey?: PrimaryKeyLike | undefined;
  readonly foreignKeys: readonly ForeignKeyLike[];
}

export interface SchemaLike {
  readonly name: string;
  readonly tables: readonly TableLike[];
}

export interface DbLike {
  readonly schemas: readonly SchemaLike[];
}

/** Options for {@link mapDb}. All optional; injected so the mapper stays pure. */
export interface MapOptions {
  /** Include only schemas whose name is in this list. */
  schemas?: readonly string[] | undefined;
  /** Include only tables whose name is in this list (matched across all included schemas). */
  tables?: readonly string[] | undefined;
  /** Approximate row counts keyed by `"<schema>.<table>"`. */
  rowCounts?: ReadonlyMap<string, number> | undefined;
}

/**
 * The two canonical suffixes pg-structure embeds in a temporal type's `name`.
 * The fractional-seconds precision belongs BEFORE the suffix, not at the end.
 */
const TIME_ZONE_SUFFIXES = [' without time zone', ' with time zone'] as const;

/**
 * Render a column's full SQL type string from its pg-structure parts, e.g.
 * `character varying(255)`, `numeric(6,2)`, `text[]`. Length and precision are
 * mutually exclusive in Postgres, so at most one parenthesised modifier is emitted.
 *
 * Temporal types (`timestamp`/`time` `with`/`without time zone`) carry their
 * fractional-seconds precision in `column.precision`, but pg-structure reports the
 * canonical name with the zone suffix already attached. The precision modifier must
 * sit right after the base word — `timestamp(3) with time zone`, not the invalid
 * `timestamp with time zone(3)`. `interval`/plain `timestamp`/`time` have no suffix,
 * so appending the modifier at the end (as for `numeric`) is already correct.
 */
export function formatColumnType(column: ColumnLike): string {
  let modifier = '';
  if (column.length !== undefined) {
    modifier = `(${column.length})`;
  } else if (column.precision !== undefined) {
    modifier =
      column.scale !== undefined
        ? `(${column.precision},${column.scale})`
        : `(${column.precision})`;
  }
  const arraySuffix = '[]'.repeat(Math.max(0, column.arrayDimension));
  const name = column.type.name;
  for (const zone of TIME_ZONE_SUFFIXES) {
    if (name.endsWith(zone)) {
      const base = name.slice(0, name.length - zone.length);
      return `${base}${modifier}${zone}${arraySuffix}`;
    }
  }
  return `${name}${modifier}${arraySuffix}`;
}

function mapColumn(column: ColumnLike): ColumnModel {
  const base: ColumnModel = {
    name: column.name,
    type: formatColumnType(column),
    nullable: !column.notNull,
  };
  return column.default === null ? base : { ...base, default: String(column.default) };
}

function mapIndex(index: IndexLike): IndexModel {
  // Prefer `columnsAndExpressions` so expression indexes (e.g. `lower(email)`) keep
  // their expression text rather than collapsing to an empty column list. A column is
  // an object with a `name`; an expression is the raw SQL string.
  const parts = index.columnsAndExpressions ?? index.columns;
  return {
    name: index.name,
    columns: parts.map((c) => (typeof c === 'string' ? c : c.name)),
    unique: index.isUnique,
  };
}

function mapForeignKey(fk: ForeignKeyLike): ForeignKeyModel {
  return {
    name: fk.name,
    columns: fk.columns.map((c) => c.name),
    referencedTable: fk.referencedTable.name,
    referencedColumns: fk.referencedColumns.map((c) => c.name),
  };
}

function mapTable(table: TableLike, schemaName: string, opts: MapOptions): TableModel {
  const model: TableModel = {
    name: table.name,
    columns: table.columns.map(mapColumn),
    indexes: table.indexes.map(mapIndex),
    foreignKeys: table.foreignKeys.map(mapForeignKey),
  };
  if (table.primaryKey && table.primaryKey.columns.length > 0) {
    model.primaryKey = table.primaryKey.columns.map((c) => c.name);
  }
  const approx = opts.rowCounts?.get(`${schemaName}.${table.name}`);
  if (approx !== undefined) {
    model.approxRowCount = approx;
  }
  return model;
}

/**
 * Pure mapper: project a `pg-structure`-shaped object graph into the compact
 * {@link SchemaModel}. Filters to requested schemas/tables and injects row counts
 * when provided. No I/O — safe to unit-test with hand-built {@link DbLike} fixtures.
 */
export function mapDb(db: DbLike, opts: MapOptions = {}): SchemaModel {
  const schemaFilter = opts.schemas ? new Set(opts.schemas) : undefined;
  const tableFilter = opts.tables ? new Set(opts.tables) : undefined;

  const schemas: SchemaEntry[] = [];
  for (const schema of db.schemas) {
    if (schemaFilter && !schemaFilter.has(schema.name)) continue;
    const tables = schema.tables
      .filter((t) => !tableFilter || tableFilter.has(t.name))
      .map((t) => mapTable(t, schema.name, opts));
    schemas.push({ name: schema.name, tables });
  }
  return { schemas };
}
