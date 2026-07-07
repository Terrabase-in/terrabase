import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp } from 'node:fs/promises';
import {
  appendActivity,
  readActivity,
  activityLogPath,
  targetIdFromDsn,
  type ActivityRecord,
} from '../src/activity.js';

function record(over: Partial<ActivityRecord> = {}): ActivityRecord {
  return {
    id: 'r1',
    ts: '2026-07-08T00:00:00.000Z',
    source: 'claude-code',
    project: { path: '/dev/acme', name: 'acme', targetId: 'localhost:5432/acme' },
    tool: 'propose_migration',
    verdict: 'warn',
    summary: 'Adds an index concurrently.',
    bestPractices: ['Use CREATE INDEX CONCURRENTLY'],
    changes: { sql: 'CREATE INDEX CONCURRENTLY i ON t (c);', diagnostics: [] },
    status: 'proposed',
    ...over,
  };
}

describe('activity log', () => {
  it('appends and reads records newest-first', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tb-act-'));
    const path = join(dir, 'activity.jsonl');
    await appendActivity(record({ id: 'A', ts: '2026-07-08T00:00:00.000Z' }), { path });
    await appendActivity(record({ id: 'B', ts: '2026-07-08T01:00:00.000Z' }), { path });
    const recs = await readActivity({ path });
    expect(recs.map((r) => r.id)).toEqual(['B', 'A']);
  });

  it('returns [] when the log file does not exist', async () => {
    const recs = await readActivity({ path: join(tmpdir(), 'tb-does-not-exist-xyz.jsonl') });
    expect(recs).toEqual([]);
  });

  it('skips malformed lines instead of throwing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tb-act-'));
    const path = join(dir, 'activity.jsonl');
    const { appendFile } = await import('node:fs/promises');
    await appendFile(path, 'not json\n', 'utf8');
    await appendActivity(record({ id: 'ok' }), { path });
    const recs = await readActivity({ path });
    expect(recs.map((r) => r.id)).toEqual(['ok']);
  });

  it('redacts DSN passwords in sql/summary/intent/bestPractices before writing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tb-act-'));
    const path = join(dir, 'activity.jsonl');
    await appendActivity(
      record({
        intent: 'connect postgres://u:secret@h:5432/db',
        summary: 'uses postgres://u:secret@h:5432/db',
        bestPractices: ['note postgres://u:secret@h:5432/db'],
        changes: { sql: "CREATE ROLE r; -- postgres://u:secret@h:5432/db", diagnostics: [] },
      }),
      { path },
    );
    const { readFile } = await import('node:fs/promises');
    const raw = await readFile(path, 'utf8');
    expect(raw).not.toContain('secret');
  });

  it('activityLogPath honors TERRABASE_ACTIVITY_LOG override', () => {
    expect(activityLogPath({ TERRABASE_ACTIVITY_LOG: '/custom/a.jsonl' })).toBe('/custom/a.jsonl');
    const def = activityLogPath({});
    expect(def.endsWith('/.terrabase/activity.jsonl')).toBe(true);
  });

  it('targetIdFromDsn yields a non-secret host:port/db identity', () => {
    expect(targetIdFromDsn('postgres://u:secret@myhost:6543/mydb')).toBe('myhost:6543/mydb');
    expect(targetIdFromDsn('postgres://u:secret@myhost:6543/mydb')).not.toContain('secret');
  });
});
