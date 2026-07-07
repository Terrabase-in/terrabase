import { describe, it, expect } from 'vitest';
import * as llm from '../src/index.js';

describe('@terrabase-v2/llm public API', () => {
  it('re-exports the client, transport, draft, and schema helpers', () => {
    expect(typeof llm.createLlmClient).toBe('function');
    expect(typeof llm.ollamaChat).toBe('function');
    expect(typeof llm.draftMigration).toBe('function');
    expect(typeof llm.zodToJsonSchema).toBe('function');
    expect(llm.DraftMigrationSchema).toBeDefined();
  });

  it('wires createLlmClient + draftMigration together over a fake transport', async () => {
    const client = llm.createLlmClient({
      chat: () => Promise.resolve({ message: { content: JSON.stringify({ sql: 'SELECT 1;' }) } }),
      model: 'm',
    });
    const draft = await llm.draftMigration(client, { intent: 'noop' });
    expect(draft.sql).toBe('SELECT 1;');
  });
});
