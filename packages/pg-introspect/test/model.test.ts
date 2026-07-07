import { describe, it, expect } from 'vitest';
import { SchemaModelSchema, type SchemaModel } from '../src/model.js';

const full: SchemaModel = {
  schemas: [
    {
      name: 'public',
      tables: [
        {
          name: 'account',
          columns: [
            { name: 'id', type: 'integer', nullable: false },
            { name: 'email', type: 'character varying(255)', nullable: false },
            { name: 'note', type: 'text', nullable: true, default: "'x'::text" },
          ],
          primaryKey: ['id'],
          indexes: [{ name: 'account_email_key', columns: ['email'], unique: true }],
          foreignKeys: [],
          approxRowCount: 42,
        },
      ],
    },
  ],
};

describe('SchemaModelSchema', () => {
  it('round-trips a fully-populated model', () => {
    const parsed = SchemaModelSchema.parse(full);
    expect(parsed).toEqual(full);
  });

  it('accepts a minimal model with all optionals omitted', () => {
    const minimal = {
      schemas: [
        {
          name: 'public',
          tables: [
            {
              name: 't',
              columns: [{ name: 'a', type: 'integer', nullable: true }],
              indexes: [],
              foreignKeys: [{ columns: ['a'], referencedTable: 'b', referencedColumns: ['id'] }],
            },
          ],
        },
      ],
    };
    expect(() => SchemaModelSchema.parse(minimal)).not.toThrow();
  });

  it('accepts an empty database', () => {
    expect(SchemaModelSchema.parse({ schemas: [] })).toEqual({ schemas: [] });
  });

  it('rejects a column missing `nullable`', () => {
    const bad = {
      schemas: [
        {
          name: 'public',
          tables: [
            { name: 't', columns: [{ name: 'a', type: 'int' }], indexes: [], foreignKeys: [] },
          ],
        },
      ],
    };
    expect(() => SchemaModelSchema.parse(bad)).toThrow();
  });

  it('rejects a non-numeric approxRowCount', () => {
    const bad = {
      schemas: [
        {
          name: 'public',
          tables: [
            {
              name: 't',
              columns: [],
              indexes: [],
              foreignKeys: [],
              approxRowCount: 'lots',
            },
          ],
        },
      ],
    };
    expect(() => SchemaModelSchema.parse(bad)).toThrow();
  });
});
