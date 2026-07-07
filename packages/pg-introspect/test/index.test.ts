import { describe, it, expect } from 'vitest';
import * as api from '../src/index.js';

describe('public API', () => {
  it('exports the mapper, live entrypoint and zod schema', () => {
    expect(typeof api.inspectSchema).toBe('function');
    expect(typeof api.mapDb).toBe('function');
    expect(typeof api.formatColumnType).toBe('function');
    expect(typeof api.SchemaModelSchema.parse).toBe('function');
  });

  it('SchemaModelSchema validates an empty model', () => {
    expect(api.SchemaModelSchema.parse({ schemas: [] })).toEqual({ schemas: [] });
  });
});
