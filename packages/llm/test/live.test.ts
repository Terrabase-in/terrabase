import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { loadConfig } from '@terrabase-v2/core';
import { createLlmClient } from '../src/client.js';
import { ollamaChat } from '../src/ollama.js';

/**
 * Live round-trip against a real Ollama server. Auto-skips unless
 * OLLAMA_LIVE_TEST is set — this environment has no Ollama, so it SKIPS here.
 * Run with: OLLAMA_LIVE_TEST=1 pnpm test (requires the model pulled).
 */
describe.skipIf(!process.env.OLLAMA_LIVE_TEST)('live Ollama structured output', () => {
  it('returns schema-valid structured output from the real model', async () => {
    const config = loadConfig();
    const client = createLlmClient({
      chat: ollamaChat({ host: config.ollamaHost }),
      model: config.ollamaModel,
    });

    const Schema = z.object({ greeting: z.string() });
    const result = await client.generateStructured(Schema, {
      prompt: 'Respond with a JSON object having a single field "greeting" set to the word hello.',
    });

    expect(typeof result.greeting).toBe('string');
  });
});
