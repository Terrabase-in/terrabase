import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { TerrabaseError } from '@terrabase-v2/core';
import { createLlmClient, type ChatFn, type ChatFnRequest } from '../src/client.js';

const Schema = z.object({ answer: z.string(), count: z.number().int() });

/** A fake ChatFn that records every request and returns a scripted content sequence. */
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

describe('createLlmClient.generateStructured', () => {
  it('returns the parsed value and passes format + temperature 0 (happy path)', async () => {
    const { chat, requests } = scriptedChat([JSON.stringify({ answer: 'ok', count: 2 })]);
    const client = createLlmClient({ chat, model: 'test-model' });

    const result = await client.generateStructured(Schema, { prompt: 'give me an answer' });

    expect(result).toEqual({ answer: 'ok', count: 2 });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.model).toBe('test-model');
    expect(requests[0]?.format).toBeDefined();
    expect(requests[0]?.options?.temperature).toBe(0);
    // the prompt is present as a user message
    expect(
      requests[0]?.messages.some(
        (m) => m.role === 'user' && m.content.includes('give me an answer'),
      ),
    ).toBe(true);
  });

  it('includes the system prompt as a system message when provided', async () => {
    const { chat, requests } = scriptedChat([JSON.stringify({ answer: 'ok', count: 1 })]);
    const client = createLlmClient({ chat, model: 'm' });

    await client.generateStructured(Schema, { system: 'you are a bot', prompt: 'hi' });

    expect(requests[0]?.messages[0]).toEqual({ role: 'system', content: 'you are a bot' });
  });

  it('retries on invalid JSON then schema violation, feeding the error back, then succeeds', async () => {
    const { chat, requests } = scriptedChat([
      'not json at all',
      JSON.stringify({ answer: 'ok' }), // missing `count` -> zod error
      JSON.stringify({ answer: 'ok', count: 3 }),
    ]);
    const client = createLlmClient({ chat, model: 'm' });

    const result = await client.generateStructured(Schema, { prompt: 'p', maxRetries: 2 });

    expect(result).toEqual({ answer: 'ok', count: 3 });
    expect(requests).toHaveLength(3);
    // second call carries feedback about the invalid JSON
    const secondMsgs = requests[1]?.messages ?? [];
    expect(secondMsgs.some((m) => m.role === 'user' && /json/i.test(m.content))).toBe(true);
    // third call carries feedback mentioning the missing `count` path
    const thirdMsgs = requests[2]?.messages ?? [];
    expect(thirdMsgs.some((m) => m.content.includes('count'))).toBe(true);
    // the model's prior (bad) reply is echoed back as an assistant turn
    expect(thirdMsgs.some((m) => m.role === 'assistant')).toBe(true);
  });

  it('clamps a negative maxRetries to a single attempt (F2)', async () => {
    const { chat, requests } = scriptedChat([JSON.stringify({ answer: 'ok', count: 5 })]);
    const client = createLlmClient({ chat, model: 'm' });

    const result = await client.generateStructured(Schema, { prompt: 'p', maxRetries: -1 });

    // A negative maxRetries must still make exactly one chat call and return the
    // valid output — not silently run zero attempts and throw.
    expect(result).toEqual({ answer: 'ok', count: 5 });
    expect(requests).toHaveLength(1);
  });

  it('carries format + temperature 0 on RETRY calls too, not just the first (F4)', async () => {
    const { chat, requests } = scriptedChat([
      'not json',
      JSON.stringify({ answer: 'ok' }), // missing count -> schema error
      JSON.stringify({ answer: 'ok', count: 7 }),
    ]);
    const client = createLlmClient({ chat, model: 'm' });

    const result = await client.generateStructured(Schema, { prompt: 'p', maxRetries: 2 });

    expect(result).toEqual({ answer: 'ok', count: 7 });
    expect(requests).toHaveLength(3);
    // EVERY request in the retry sequence must constrain the model identically.
    for (const req of requests) {
      expect(req.format).toBeDefined();
      expect(req.options?.temperature).toBe(0);
    }
  });

  it('maps a malformed transport response (no message) to LLM_INVALID_OUTPUT, not a bare TypeError (F3)', async () => {
    // A transport that returns an object with no `message` must feed the retry
    // loop and ultimately throw a classified TerrabaseError, never a raw
    // TypeError from reading `res.message.content`.
    const requests: ChatFnRequest[] = [];
    const chat: ChatFn = (req) => {
      requests.push(req);
      return Promise.resolve({} as unknown as { message: { content: string } });
    };
    const client = createLlmClient({ chat, model: 'm' });

    const err = await client
      .generateStructured(Schema, { prompt: 'p', maxRetries: 1 })
      .then(() => null)
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(TerrabaseError);
    expect((err as TerrabaseError).code).toBe('LLM_INVALID_OUTPUT');
    // 1 initial + 1 retry — the malformed response fed the loop rather than
    // aborting it with an unclassified throw.
    expect(requests).toHaveLength(2);
  });

  it('throws TerrabaseError LLM_INVALID_OUTPUT after exhausting retries', async () => {
    const { chat, requests } = scriptedChat(['still not json']);
    const client = createLlmClient({ chat, model: 'm' });

    await expect(
      client.generateStructured(Schema, { prompt: 'p', maxRetries: 2 }),
    ).rejects.toMatchObject({ code: 'LLM_INVALID_OUTPUT' });

    // 1 initial + 2 retries = 3 attempts
    expect(requests).toHaveLength(3);
    await expect(
      client.generateStructured(Schema, { prompt: 'p', maxRetries: 0 }),
    ).rejects.toBeInstanceOf(TerrabaseError);
  });
});
