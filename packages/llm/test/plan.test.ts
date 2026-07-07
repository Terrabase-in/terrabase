import { describe, it, expect } from 'vitest';
import { createLlmClient, type ChatFn, type ChatFnRequest } from '../src/client.js';
import { planChange } from '../src/plan.js';

function scriptedChat(contents: string[]): { chat: ChatFn; requests: ChatFnRequest[] } {
  const requests: ChatFnRequest[] = [];
  let i = 0;
  const chat: ChatFn = (req) => {
    requests.push(req);
    const content = contents[Math.min(i, contents.length - 1)] ?? '';
    i += 1;
    return Promise.resolve({ message: { content } });
  };
  return { chat, requests };
}

describe('planChange', () => {
  it('returns a validated advisory plan and includes the sql in the prompt', async () => {
    const { chat, requests } = scriptedChat([
      JSON.stringify({
        summary: 'Adds an index concurrently.',
        bestPractices: ['Use CONCURRENTLY'],
        steps: ['Run CREATE INDEX CONCURRENTLY'],
        risks: ['Longer build time'],
      }),
    ]);
    const client = createLlmClient({ chat, model: 'm' });

    const plan = await planChange(client, { sql: 'CREATE INDEX i ON t (c);', pgVersion: 16 });

    expect(plan.summary).toContain('index');
    expect(plan.bestPractices).toEqual(['Use CONCURRENTLY']);
    const userMsg = requests[0]?.messages.find((m) => m.role === 'user')?.content ?? '';
    expect(userMsg).toContain('CREATE INDEX i ON t (c);');
    expect(requests[0]?.options?.temperature).toBe(0);
  });

  it('surfaces provided diagnostics in the prompt so the model can address them', async () => {
    const { chat, requests } = scriptedChat([
      JSON.stringify({ summary: 's', bestPractices: [], steps: [], risks: [] }),
    ]);
    const client = createLlmClient({ chat, model: 'm' });

    await planChange(client, {
      sql: 'DROP TABLE users;',
      diagnostics: [
        {
          ruleId: 'ban-drop-table',
          severity: 'block',
          title: 'Drop table',
          message: 'Irreversible data loss',
          statementIndex: 0,
        },
      ],
    });

    const userMsg = requests[0]?.messages.find((m) => m.role === 'user')?.content ?? '';
    expect(userMsg).toContain('ban-drop-table');
  });
});
