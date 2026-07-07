import { z } from 'zod';

/**
 * Convert a Zod schema into a JSON Schema object for Ollama's `format` field.
 *
 * Single source of truth: the SAME Zod schema is used to constrain the model
 * (via this JSON Schema) and to validate the response at the boundary. Uses
 * Zod 4's built-in `z.toJSONSchema` — no `zod-to-json-schema` dependency.
 */
export function zodToJsonSchema(schema: z.ZodType) {
  return z.toJSONSchema(schema);
}

/** A JSON Schema object, as produced by {@link zodToJsonSchema}. */
export type JsonSchema = ReturnType<typeof zodToJsonSchema>;
