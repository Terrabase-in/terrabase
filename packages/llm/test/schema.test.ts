import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { zodToJsonSchema } from '../src/schema.js';

describe('zodToJsonSchema', () => {
  it('converts a zod object into a JSON Schema object', () => {
    const schema = z.object({
      sql: z.string().describe('the migration SQL'),
      rationale: z.string().optional(),
    });

    const json = zodToJsonSchema(schema) as {
      type?: string;
      properties?: Record<string, unknown>;
      required?: string[];
    };

    expect(json.type).toBe('object');
    expect(json.properties).toHaveProperty('sql');
    expect(json.properties).toHaveProperty('rationale');
    expect(json.required).toEqual(['sql']);
  });
});
