import { describe, it, expect } from 'vitest';
import { mapDb, formatColumnType, type DbLike, type ColumnLike } from '../src/map.js';
import { SchemaModelSchema } from '../src/model.js';

/** Build a minimal ColumnLike, defaulting the rarely-set fields. */
function col(partial: Partial<ColumnLike> & { name: string }): ColumnLike {
  return {
    notNull: false,
    type: { name: 'integer' },
    arrayDimension: 0,
    default: null,
    ...partial,
  };
}

/** A two-schema fixture: public.account (PK, unique index, no FK) + public.contact (FK → account). */
const db: DbLike = {
  schemas: [
    {
      name: 'public',
      tables: [
        {
          name: 'account',
          columns: [
            col({ name: 'id', notNull: true, type: { name: 'integer' } }),
            col({
              name: 'email',
              notNull: true,
              type: { name: 'character varying' },
              length: 255,
            }),
            col({ name: 'balance', type: { name: 'numeric' }, precision: 6, scale: 2 }),
            col({ name: 'tags', type: { name: 'text' }, arrayDimension: 1 }),
            col({ name: 'status', type: { name: 'text' }, default: "'active'::text" }),
          ],
          primaryKey: { columns: [{ name: 'id' }] },
          indexes: [
            { name: 'account_pkey', isUnique: true, columns: [{ name: 'id' }] },
            { name: 'account_email_key', isUnique: true, columns: [{ name: 'email' }] },
          ],
          foreignKeys: [],
        },
        {
          name: 'contact',
          columns: [col({ name: 'id', notNull: true }), col({ name: 'account_id', notNull: true })],
          primaryKey: { columns: [{ name: 'id' }] },
          indexes: [
            { name: 'contact_account_id_idx', isUnique: false, columns: [{ name: 'account_id' }] },
          ],
          foreignKeys: [
            {
              name: 'contact_account_id_fkey',
              columns: [{ name: 'account_id' }],
              referencedTable: { name: 'account' },
              referencedColumns: [{ name: 'id' }],
            },
          ],
        },
      ],
    },
    {
      name: 'audit',
      tables: [
        {
          name: 'log',
          columns: [col({ name: 'id', notNull: true })],
          primaryKey: undefined,
          indexes: [],
          foreignKeys: [],
        },
      ],
    },
  ],
};

describe('formatColumnType', () => {
  it('renders a plain type', () => {
    expect(formatColumnType(col({ name: 'x', type: { name: 'integer' } }))).toBe('integer');
  });
  it('renders length-parameterised types', () => {
    expect(
      formatColumnType(col({ name: 'x', type: { name: 'character varying' }, length: 255 })),
    ).toBe('character varying(255)');
  });
  it('renders precision/scale for numeric', () => {
    expect(
      formatColumnType(col({ name: 'x', type: { name: 'numeric' }, precision: 6, scale: 2 })),
    ).toBe('numeric(6,2)');
  });
  it('renders precision-only', () => {
    expect(formatColumnType(col({ name: 'x', type: { name: 'numeric' }, precision: 8 }))).toBe(
      'numeric(8)',
    );
  });
  it('renders array dimensions', () => {
    expect(formatColumnType(col({ name: 'x', type: { name: 'text' }, arrayDimension: 2 }))).toBe(
      'text[][]',
    );
  });

  it('places precision before the "with time zone" suffix (timestamptz)', () => {
    expect(
      formatColumnType(
        col({ name: 'x', type: { name: 'timestamp with time zone' }, precision: 3 }),
      ),
    ).toBe('timestamp(3) with time zone');
  });

  it('places precision before the "without time zone" suffix (timestamp)', () => {
    expect(
      formatColumnType(
        col({ name: 'x', type: { name: 'timestamp without time zone' }, precision: 0 }),
      ),
    ).toBe('timestamp(0) without time zone');
  });

  it('places precision before the suffix for "time with time zone" (timetz)', () => {
    expect(
      formatColumnType(col({ name: 'x', type: { name: 'time with time zone' }, precision: 3 })),
    ).toBe('time(3) with time zone');
  });

  it('appends precision directly for interval', () => {
    expect(formatColumnType(col({ name: 'x', type: { name: 'interval' }, precision: 3 }))).toBe(
      'interval(3)',
    );
  });

  it('leaves a temporal type without precision unchanged', () => {
    expect(
      formatColumnType(col({ name: 'x', type: { name: 'timestamp with time zone' } })),
    ).toBe('timestamp with time zone');
  });

  it('places precision before the suffix even with an array dimension', () => {
    expect(
      formatColumnType(
        col({
          name: 'x',
          type: { name: 'timestamp with time zone' },
          precision: 3,
          arrayDimension: 1,
        }),
      ),
    ).toBe('timestamp(3) with time zone[]');
  });
});

describe('mapDb', () => {
  it('produces a model that parses via SchemaModelSchema', () => {
    const model = mapDb(db);
    expect(() => SchemaModelSchema.parse(model)).not.toThrow();
  });

  it('maps columns, nullability, types and defaults', () => {
    const account = mapDb(db).schemas[0]!.tables[0]!;
    expect(account.name).toBe('account');
    expect(account.columns).toEqual([
      { name: 'id', type: 'integer', nullable: false },
      { name: 'email', type: 'character varying(255)', nullable: false },
      { name: 'balance', type: 'numeric(6,2)', nullable: true },
      { name: 'tags', type: 'text[]', nullable: true },
      { name: 'status', type: 'text', nullable: true, default: "'active'::text" },
    ]);
  });

  it('maps the primary key, indexes and foreign keys', () => {
    const model = mapDb(db);
    const account = model.schemas[0]!.tables[0]!;
    const contact = model.schemas[0]!.tables[1]!;
    expect(account.primaryKey).toEqual(['id']);
    expect(account.indexes).toEqual([
      { name: 'account_pkey', columns: ['id'], unique: true },
      { name: 'account_email_key', columns: ['email'], unique: true },
    ]);
    expect(contact.foreignKeys).toEqual([
      {
        name: 'contact_account_id_fkey',
        columns: ['account_id'],
        referencedTable: 'account',
        referencedColumns: ['id'],
      },
    ]);
  });

  it('omits primaryKey when the table has none', () => {
    const log = mapDb(db).schemas[1]!.tables[0]!;
    expect('primaryKey' in log).toBe(false);
  });

  it('injects approximate row counts by `schema.table` key', () => {
    const rowCounts = new Map<string, number>([['public.account', 1234]]);
    const model = mapDb(db, { rowCounts });
    expect(model.schemas[0]!.tables[0]!.approxRowCount).toBe(1234);
    expect('approxRowCount' in model.schemas[0]!.tables[1]!).toBe(false);
  });

  it('filters to requested schemas', () => {
    const model = mapDb(db, { schemas: ['audit'] });
    expect(model.schemas.map((s) => s.name)).toEqual(['audit']);
  });

  it('filters to requested tables across schemas', () => {
    const model = mapDb(db, { tables: ['account'] });
    const names = model.schemas.flatMap((s) => s.tables.map((t) => t.name));
    expect(names).toEqual(['account']);
  });

  it('maps an empty database to { schemas: [] }', () => {
    expect(mapDb({ schemas: [] })).toEqual({ schemas: [] });
  });

  it('includes expression text for expression indexes (columnsAndExpressions)', () => {
    // pg-structure excludes non-column expressions from `columns` (leaving []), but
    // exposes them as strings in `columnsAndExpressions`. Map the latter so an index
    // on `lower(email)` is not misreported as a zero-column index.
    const exprDb: DbLike = {
      schemas: [
        {
          name: 'public',
          tables: [
            {
              name: 'account',
              columns: [col({ name: 'email', type: { name: 'text' } })],
              primaryKey: undefined,
              foreignKeys: [],
              indexes: [
                {
                  name: 'account_lower_email_idx',
                  isUnique: false,
                  columns: [],
                  columnsAndExpressions: ['lower(email)'],
                },
                {
                  name: 'account_email_lower_idx',
                  isUnique: true,
                  columns: [{ name: 'email' }],
                  columnsAndExpressions: [{ name: 'email' }, 'lower(email)'],
                },
              ],
            },
          ],
        },
      ],
    };
    const indexes = mapDb(exprDb).schemas[0]!.tables[0]!.indexes;
    expect(indexes[0]!.columns).toEqual(['lower(email)']);
    expect(indexes[1]!.columns).toEqual(['email', 'lower(email)']);
  });
});
