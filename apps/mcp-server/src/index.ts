import { loadConfig, redactDsn, TerrabaseError, appendActivity } from '@terrabase-v2/core';
import { initLedger } from '@terrabase-v2/pg-migrate';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { buildServer } from './server.js';
import { createProposalStore } from './proposals.js';
import { createDbResources } from './db.js';
import { createServerLlm } from './llm.js';

/**
 * Wire the concrete implementations and serve over stdio.
 *
 * CRITICAL: stdout is the JSON-RPC transport — every diagnostic goes to stderr
 * (`console.error`), never `console.log`. DSNs are redacted before logging.
 * A missing database or Ollama degrades gracefully rather than crashing.
 */
async function main(): Promise<void> {
  const config = loadConfig();
  const proposals = createProposalStore();
  const db = await createDbResources(config.databaseUrl);
  const llm = createServerLlm(config);

  if (db) {
    // Ensure the append-only audit ledger exists (idempotent DDL). Best-effort:
    // a failure here must not stop the server from serving analysis-only tools.
    try {
      await initLedger(db.executor);
    } catch (err) {
      console.error(
        '[terrabase] ledger initialization failed:',
        redactDsn(err instanceof Error ? err.message : String(err)),
      );
    }
  }

  const server = buildServer({
    config,
    proposals,
    llm,
    activity: (record) => appendActivity(record),
    now: () => new Date().toISOString(),
    ...(db ? { executor: db.executor, runner: db.runner } : {}),
  });

  await server.connect(new StdioServerTransport());

  console.error(
    `[terrabase] mcp-server ready (pg${config.pgVersion}${config.readOnly ? ', read-only' : ''}).`,
  );
  if (config.databaseUrl) {
    console.error(`[terrabase] target database: ${redactDsn(config.databaseUrl)}`);
  }
  if (!db) {
    console.error(
      '[terrabase] no database connection; inspect/explain/advise/apply will return NO_DATABASE.',
    );
  }

  const shutdown = (): void => {
    void (async () => {
      await server.close().catch(() => undefined);
      if (db) await db.close().catch(() => undefined);
      process.exit(0);
    })();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  const code = err instanceof TerrabaseError ? `${err.code}: ` : '';
  console.error(`[terrabase] fatal: ${code}${redactDsn(message)}`);
  process.exit(1);
});
