import { Ollama } from 'ollama';
import type { ChatRequest, ChatResponse } from 'ollama';
import { NoLlmError } from '@terrabase-v2/core';
import type { ChatFn } from './client.js';

/**
 * The slice of the ollama client we depend on. Lets tests inject a fake without
 * a network, and keeps `ollamaChat` honest about what it actually calls.
 */
export interface OllamaLike {
  chat(req: ChatRequest & { stream?: false }): Promise<ChatResponse>;
}

const CONNECTION_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'ECONNRESET',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
]);

/**
 * True when `err` looks like the Ollama host being unreachable, rather than a
 * genuine API error. Walks the `cause`/`errors` chain because Node's `fetch`
 * wraps the real socket error (`TypeError: fetch failed` -> cause ECONNREFUSED).
 */
function isConnectionError(err: unknown, depth = 0): boolean {
  if (depth > 5 || err === null || typeof err !== 'object') return false;
  const e = err as {
    code?: unknown;
    message?: unknown;
    cause?: unknown;
    errors?: unknown;
    status_code?: unknown;
    status?: unknown;
    statusCode?: unknown;
  };

  // A numeric HTTP status is proof the host answered — a response came back, so
  // this is an API error, never a connection failure. (ollama's `ResponseError`
  // carries `status_code`.) Short-circuit before any message heuristic so a real
  // API error is not masked as `NoLlmError`.
  if (
    typeof e.status_code === 'number' ||
    typeof e.status === 'number' ||
    typeof e.statusCode === 'number'
  ) {
    return false;
  }

  if (typeof e.code === 'string' && CONNECTION_CODES.has(e.code)) return true;

  if (typeof e.message === 'string') {
    const m = e.message.toLowerCase();
    // Anchored undici/socket phrases only. A bare 'network' matcher is too broad
    // (it hits real payloads like `column "network" does not exist`), so it is
    // deliberately excluded.
    if (
      m.includes('fetch failed') ||
      m.includes('failed to fetch') ||
      m.includes('econnrefused') ||
      m.includes('econnreset') ||
      m.includes('enotfound') ||
      m.includes('other side closed')
    ) {
      return true;
    }
  }

  if (Array.isArray(e.errors) && e.errors.some((inner) => isConnectionError(inner, depth + 1))) {
    return true;
  }

  return isConnectionError(e.cause, depth + 1);
}

/**
 * Build a real `ChatFn` backed by an Ollama client at `host`. Connection
 * failures (host down / unreachable) are mapped to `NoLlmError` so callers fail
 * closed and are told to pass `sql` directly; other errors propagate unchanged.
 *
 * `deps.client` is an injection seam for tests; production uses `new Ollama`.
 */
export function ollamaChat(config: { host: string }, deps: { client?: OllamaLike } = {}): ChatFn {
  const client: OllamaLike = deps.client ?? new Ollama({ host: config.host });

  return async (req) => {
    // Build the request incrementally: under `exactOptionalPropertyTypes`,
    // ollama's optional `format`/`options` must be absent, not explicitly
    // `undefined`.
    const chatReq: ChatRequest & { stream: false } = {
      model: req.model,
      messages: req.messages,
      stream: false,
    };
    // `format` is a JSON Schema object; ollama accepts `string | object`.
    if (req.format !== undefined) chatReq.format = req.format as string | object;
    if (req.options !== undefined) chatReq.options = req.options;

    try {
      return await client.chat(chatReq);
    } catch (err) {
      if (isConnectionError(err)) {
        throw new NoLlmError();
      }
      throw err;
    }
  };
}
