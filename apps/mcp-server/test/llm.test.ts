import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { NoLlmError } from '@terrabase-v2/core';
import type { OllamaLike } from '@terrabase-v2/llm';
import { createServerLlm } from '../src/llm.js';

describe('createServerLlm', () => {
  it('surfaces NoLlmError when the ollama host is unreachable', async () => {
    const downClient = {
      chat: async () => {
        throw Object.assign(new Error('fetch failed'), { code: 'ECONNREFUSED' });
      },
    } as unknown as OllamaLike;
    const llm = createServerLlm(
      { ollamaHost: 'http://127.0.0.1:11434', ollamaModel: 'qwen2.5-coder:7b' },
      { client: downClient },
    );
    await expect(
      llm.generateStructured(z.object({ a: z.string() }), { prompt: 'hi' }),
    ).rejects.toBeInstanceOf(NoLlmError);
  });

  it('returns validated structured output on success', async () => {
    const okClient = {
      chat: async () => ({ message: { content: JSON.stringify({ a: 'ok' }) } }),
    } as unknown as OllamaLike;
    const llm = createServerLlm({ ollamaHost: 'h', ollamaModel: 'm' }, { client: okClient });
    await expect(
      llm.generateStructured(z.object({ a: z.string() }), { prompt: 'hi' }),
    ).resolves.toEqual({ a: 'ok' });
  });
});
