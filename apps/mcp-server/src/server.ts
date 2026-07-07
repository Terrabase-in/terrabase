import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ToolDeps } from './deps.js';
import {
  inspectSchemaTool,
  inspectSchemaInputShape,
  inspectSchemaOutputShape,
} from './tools/inspect-schema.js';
import {
  proposeMigrationTool,
  proposeMigrationInputShape,
  proposeMigrationOutputShape,
} from './tools/propose-migration.js';
import {
  applyMigrationTool,
  applyMigrationInputShape,
  applyMigrationOutputShape,
} from './tools/apply-migration.js';
import {
  explainQueryTool,
  explainQueryInputShape,
  explainQueryOutputShape,
} from './tools/explain-query.js';
import {
  adviseIndexTool,
  adviseIndexInputShape,
  adviseIndexOutputShape,
} from './tools/advise-index.js';

export const SERVER_NAME = 'terrabase-v2';
export const SERVER_VERSION = '0.0.0';

/** The names of every tool this server registers, for assertions and docs. */
export const TOOL_NAMES = [
  'inspect_schema',
  'propose_migration',
  'apply_migration',
  'explain_query',
  'advise_index',
] as const;

/**
 * Adapt a pure `(input, deps) => CallToolResult` handler to the SDK's tool
 * callback. The SDK has already validated `args` against the tool's `inputSchema`
 * before we are called; the cast bridges the SDK's raw-shape inference to the
 * handler's zod-inferred input type (identical at runtime).
 */
function bind<I>(
  handler: (input: I, deps: ToolDeps) => Promise<CallToolResult>,
  deps: ToolDeps,
): (args: unknown) => Promise<CallToolResult> {
  return (args) => handler(args as I, deps);
}

/**
 * Build the MCP server and register all five tools with their Zod input/output
 * schemas and structured-content handlers, wired to the injected dependencies.
 * Pure and side-effect free: it does not connect a transport (that is `index.ts`).
 */
export function buildServer(deps: ToolDeps): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  server.registerTool(
    'inspect_schema',
    {
      title: 'Inspect schema',
      description:
        'Return the compact schema model (tables, columns, indexes, foreign keys, row ' +
        'estimates), optionally filtered to schemas/tables. Read-only.',
      inputSchema: inspectSchemaInputShape,
      outputSchema: inspectSchemaOutputShape,
    },
    bind(inspectSchemaTool, deps),
  );

  server.registerTool(
    'propose_migration',
    {
      title: 'Propose migration',
      description:
        'Draft SQL from natural-language `intent` (advisory LLM) or take raw `sql`, then run ' +
        'the deterministic safety engine over every statement. Returns a SafetyReport, a ' +
        'proposalId, and an approvalToken. Applies nothing — the rules decide, not the LLM.',
      inputSchema: proposeMigrationInputShape,
      outputSchema: proposeMigrationOutputShape,
    },
    bind(proposeMigrationTool, deps),
  );

  server.registerTool(
    'apply_migration',
    {
      title: 'Apply migration',
      description:
        'Apply a previously proposed migration by id, gated on its stored safety verdict and a ' +
        'matching approval token, inside one transaction with lock/statement timeouts. Records ' +
        'the outcome in the append-only audit ledger. Refused in read-only mode.',
      inputSchema: applyMigrationInputShape,
      outputSchema: applyMigrationOutputShape,
    },
    bind(applyMigrationTool, deps),
  );

  server.registerTool(
    'explain_query',
    {
      title: 'Explain query',
      description:
        'Run EXPLAIN (FORMAT JSON[, ANALYZE, BUFFERS]) and return the parsed plan tree plus ' +
        'flagged problems (large seq scans, row mis-estimates, on-disk sorts, costly nested ' +
        'loops). `analyze:true` executes the statement inside a rolled-back transaction.',
      inputSchema: explainQueryInputShape,
      outputSchema: explainQueryOutputShape,
    },
    bind(explainQueryTool, deps),
  );

  server.registerTool(
    'advise_index',
    {
      title: 'Advise index',
      description:
        'Recommend indexes for a query: HypoPG simulation (Tier-2) when available, degrading to ' +
        'Tier-1 catalog heuristics (missing FK / unused / duplicate indexes). Also lists the ' +
        'candidate columns extracted from the query.',
      inputSchema: adviseIndexInputShape,
      outputSchema: adviseIndexOutputShape,
    },
    bind(adviseIndexTool, deps),
  );

  return server;
}
