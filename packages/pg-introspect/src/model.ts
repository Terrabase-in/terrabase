import { z } from 'zod';

/**
 * Compact, LLM-friendly projection of a live database schema. Deliberately small:
 * only the fields a migration-safety agent needs (shape, keys, indexes, relations,
 * rough size), not the full pg-structure object graph.
 */

/** A single column. `default` is the pg-structure default without typecast, stringified. */
export const ColumnModelSchema = z.object({
  name: z.string(),
  /** SQL type incl. length/precision and array suffix, e.g. `character varying(255)`, `numeric(6,2)`, `text[]`. */
  type: z.string(),
  nullable: z.boolean(),
  default: z.string().optional(),
});
export type ColumnModel = z.infer<typeof ColumnModelSchema>;

/** A (possibly multi-column) index. Includes the primary-key backing index as pg reports it. */
export const IndexModelSchema = z.object({
  name: z.string(),
  columns: z.array(z.string()),
  unique: z.boolean(),
});
export type IndexModel = z.infer<typeof IndexModelSchema>;

/** A foreign key: local columns → referenced table's columns. */
export const ForeignKeyModelSchema = z.object({
  name: z.string().optional(),
  columns: z.array(z.string()),
  referencedTable: z.string(),
  referencedColumns: z.array(z.string()),
});
export type ForeignKeyModel = z.infer<typeof ForeignKeyModelSchema>;

/** A table with its columns, primary key, indexes, foreign keys and an approximate row count. */
export const TableModelSchema = z.object({
  name: z.string(),
  columns: z.array(ColumnModelSchema),
  /** Ordered primary-key column names, when the table has a primary key. */
  primaryKey: z.array(z.string()).optional(),
  indexes: z.array(IndexModelSchema),
  foreignKeys: z.array(ForeignKeyModelSchema),
  /** Planner estimate from `pg_class.reltuples`; only present on the live path after ANALYZE. */
  approxRowCount: z.number().optional(),
});
export type TableModel = z.infer<typeof TableModelSchema>;

/** A schema (namespace) and its tables. */
export const SchemaEntrySchema = z.object({
  name: z.string(),
  tables: z.array(TableModelSchema),
});
export type SchemaEntry = z.infer<typeof SchemaEntrySchema>;

/** The whole compact schema model returned by `inspectSchema`. */
export const SchemaModelSchema = z.object({
  schemas: z.array(SchemaEntrySchema),
});
export type SchemaModel = z.infer<typeof SchemaModelSchema>;
