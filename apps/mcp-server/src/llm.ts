import { createLlmClient, ollamaChat, type LlmClient, type OllamaLike } from '@terrabase-v2/llm';
import type { TerrabaseConfig } from '@terrabase-v2/core';

/**
 * Build the advisory LLM client from config. The transport (`ollamaChat`) maps a
 * down/unreachable Ollama host to `NoLlmError` at call time, so a client is
 * always constructed; the "no LLM" degradation surfaces when `propose_migration`
 * with an `intent` actually calls it. `deps.client` is an injection seam for
 * tests (a fake `OllamaLike`); production uses a real Ollama client.
 */
export function createServerLlm(
  config: Pick<TerrabaseConfig, 'ollamaHost' | 'ollamaModel'>,
  deps: { client?: OllamaLike } = {},
): LlmClient {
  const chat = ollamaChat(
    { host: config.ollamaHost },
    deps.client ? { client: deps.client } : {},
  );
  return createLlmClient({ chat, model: config.ollamaModel });
}
