import { z } from 'zod';
import { NoDatabaseError } from '@terrabase-v2/core';
import {
  inspectSchema,
  SchemaEntrySchema,
  type InspectSchemaOptions,
} from '@terrabase-v2/pg-introspect';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ToolDeps } from '../deps.js';
import { toToolError, toolSuccess } from '../errors.js';

const inputObject = z.object({
  schemas: z.array(z.string().min(1)).optional().describe('Restrict introspection to these schemas.'),
  tables: z
    .array(z.string().min(1))
    .optional()
    .describe('Restrict the result to these table names (across the included schemas).'),
});

export const inspectSchemaInputShape = inputObject.shape;
export type InspectSchemaInput = z.infer<typeof inputObject>;

export const inspectSchemaOutputShape = {
  schemas: z.array(SchemaEntrySchema),
};

/**
 * `inspect_schema` — return the compact schema model (optionally filtered to
 * schemas/tables). Read-only. Opens and closes a dedicated connection from the
 * configured DSN; with no database configured it raises `NoDatabaseError`.
 */
export async function inspectSchemaTool(
  input: InspectSchemaInput,
  deps: ToolDeps,
): Promise<CallToolResult> {
  try {
    const { databaseUrl } = deps.config;
    if (!databaseUrl) throw new NoDatabaseError();

    const opts: InspectSchemaOptions = {
      dsn: databaseUrl,
      ...(input.schemas ? { schemas: input.schemas } : {}),
      ...(input.tables ? { tables: input.tables } : {}),
    };
    const model = await inspectSchema(opts);

    const tableCount = model.schemas.reduce((n, s) => n + s.tables.length, 0);
    const text = `Inspected ${model.schemas.length} schema(s), ${tableCount} table(s).`;
    return toolSuccess(text, model);
  } catch (err) {
    return toToolError(err);
  }
}
