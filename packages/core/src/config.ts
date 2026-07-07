import { z } from 'zod';
import { TerrabaseError } from './errors.js';
import { DEFAULT_PG_VERSION, parsePgMajor } from './pg-version.js';

/**
 * Runtime configuration, sourced entirely from environment variables.
 * Only secret *names* live in code; values come from the environment.
 */
export interface TerrabaseConfig {
  /** Target Postgres DSN, or undefined when no DB is configured. */
  databaseUrl: string | undefined;
  /** Analyzer's assumed PG major version when no live connection exists. */
  pgVersion: number;
  ollamaHost: string;
  ollamaModel: string;
  readOnly: boolean;
  lockTimeoutMs: number;
  statementTimeoutMs: number;
}

const boolFromEnv = z
  .string()
  .optional()
  .transform((v) => v === 'true' || v === '1');

const intFromEnv = (fallback: number) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? fallback : Number(v)))
    .pipe(z.number().int().nonnegative());

const EnvSchema = z.object({
  TERRABASE_DATABASE_URL: z.string().min(1).optional(),
  TERRABASE_PG_VERSION: z.string().optional(),
  OLLAMA_HOST: z.string().optional(),
  OLLAMA_MODEL: z.string().optional(),
  TERRABASE_READ_ONLY: boolFromEnv,
  TERRABASE_LOCK_TIMEOUT_MS: intFromEnv(5000),
  TERRABASE_STATEMENT_TIMEOUT_MS: intFromEnv(60000),
});

/** Build config from a raw environment map (defaults to `process.env`). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): TerrabaseConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    throw new TerrabaseError('CONFIG_ERROR', 'Invalid environment configuration', {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  const e = parsed.data;
  return {
    databaseUrl: e.TERRABASE_DATABASE_URL,
    pgVersion: e.TERRABASE_PG_VERSION ? parsePgMajor(e.TERRABASE_PG_VERSION) : DEFAULT_PG_VERSION,
    ollamaHost: e.OLLAMA_HOST ?? 'http://127.0.0.1:11434',
    ollamaModel: e.OLLAMA_MODEL ?? 'qwen2.5-coder:7b',
    readOnly: e.TERRABASE_READ_ONLY,
    lockTimeoutMs: e.TERRABASE_LOCK_TIMEOUT_MS,
    statementTimeoutMs: e.TERRABASE_STATEMENT_TIMEOUT_MS,
  };
}
