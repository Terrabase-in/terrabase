import { describe, it, expect } from 'vitest';
import { createLlmClient, type ChatFn, type ChatFnRequest } from '../src/client.js';
import { draftMigration, DraftMigrationSchema } from '../src/draft.js';

function scriptedChat(content: string): { chat: ChatFn; requests: ChatFnRequest[] } {
  const requests: ChatFnRequest[] = [];
  const chat: ChatFn = (req) => {
    requests.push(req);
    return Promise.resolve({ message: { content } });
  };
  return { chat, requests };
}

describe('draftMigration', () => {
  it('returns the drafted sql + rationale and threads the intent into the prompt', async () => {
    const { chat, requests } = scriptedChat(
      JSON.stringify({
        sql: 'ALTER TABLE users ADD COLUMN email text;',
        rationale: 'adds the requested column',
      }),
    );
    const client = createLlmClient({ chat, model: 'm' });

    const result = await draftMigration(client, {
      intent: 'add an email column to users',
      schemaContext: 'table users(id int)',
      pgVersion: 16,
    });

    expect(result).toEqual({
      sql: 'ALTER TABLE users ADD COLUMN email text;',
      rationale: 'adds the requested column',
    });

    const allContent = (requests[0]?.messages ?? []).map((m) => m.content).join('\n');
    expect(allContent).toContain('add an email column to users');
    expect(allContent).toContain('table users(id int)');
    // a system message establishes the Postgres-DDL / safety framing
    expect(requests[0]?.messages.some((m) => m.role === 'system')).toBe(true);
  });

  it('works without optional context and omits rationale when the model does', async () => {
    const { chat } = scriptedChat(JSON.stringify({ sql: 'CREATE INDEX ...;' }));
    const client = createLlmClient({ chat, model: 'm' });

    const result = await draftMigration(client, { intent: 'add an index' });
    expect(result.sql).toBe('CREATE INDEX ...;');
    expect(result.rationale).toBeUndefined();
  });

  it('exposes a zod schema for {sql, rationale?}', () => {
    expect(DraftMigrationSchema.safeParse({ sql: 'SELECT 1' }).success).toBe(true);
    expect(DraftMigrationSchema.safeParse({ rationale: 'no sql' }).success).toBe(false);
  });
});
