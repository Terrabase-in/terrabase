import { describe, it, expect, beforeAll } from 'vitest';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ChatFn } from '@terrabase-v2/llm';

beforeAll(() => {
  delete process.env['TERRABASE_DATABASE_URL'];
});

describe('desktop intelligence bridge', () => {
  it('draftSql returns parsed SQL from an injected advisory client', async () => {
    const { draftSql } = await import('../src/main/bridge');
    const { createLlmClient } = await import('@terrabase-v2/llm');
    const chat: ChatFn = () =>
      Promise.resolve({
        message: { content: JSON.stringify({ sql: 'CREATE INDEX CONCURRENTLY i ON t (c);' }) },
      });
    const client = createLlmClient({ chat, model: 'fake' });
    const res = await draftSql('add an index on t.c', 16, client);
    expect(res.sql).toContain('CREATE INDEX CONCURRENTLY');
  });

  it('listActivity reads the shared log newest-first', async () => {
    const path = join(tmpdir(), `tb-desktop-activity-${Date.now()}.jsonl`);
    process.env['TERRABASE_ACTIVITY_LOG'] = path;
    const { appendActivity } = await import('@terrabase-v2/core');
    const base = {
      source: 'desktop' as const,
      project: { path: '/dev/x', name: 'x', targetId: 'localhost:5555/x' },
      tool: 'propose_migration',
      verdict: 'ok' as const,
      summary: 's',
      bestPractices: [],
      changes: { sql: 'SELECT 1;', diagnostics: [] },
      status: 'proposed' as const,
    };
    await appendActivity({ ...base, id: 'A', ts: '2026-07-08T00:00:00.000Z' }, { path });
    await appendActivity({ ...base, id: 'B', ts: '2026-07-08T01:00:00.000Z' }, { path });
    const { listActivity } = await import('../src/main/bridge');
    const recs = await listActivity();
    expect(recs[0]?.id).toBe('B');
  });
});
