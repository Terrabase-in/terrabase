/**
 * Minimal database surface the apply orchestration depends on. A real `pg.Client`
 * / `pg.PoolClient` satisfies it, as does the recording fake used in unit tests —
 * keeping apply logic DB-agnostic and fully testable offline.
 */
export interface SqlExecutor {
  query(text: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}
