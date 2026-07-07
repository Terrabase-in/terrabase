import { z } from 'zod';
import { TerrabaseError } from '@terrabase-v2/core';
import { zodToJsonSchema } from './schema.js';

/** A single chat turn. Matches ollama's `Message` (subset we rely on). */
export interface ChatMessage {
  role: string;
  content: string;
}

/**
 * The request shape passed to a transport. A structural subset of ollama's
 * `ChatRequest` so a real ollama client can back it (see `ollamaChat`).
 */
export interface ChatFnRequest {
  model: string;
  messages: ChatMessage[];
  /** JSON Schema constraining the output (ollama's `format`). */
  format?: unknown;
  options?: { temperature?: number };
}

/** The response shape we consume. A structural subset of ollama's `ChatResponse`. */
export interface ChatFnResponse {
  message: { content: string };
}

/**
 * Injectable transport. In production this is `ollamaChat({ host })`; in unit
 * tests it is a fake. Keeping this a plain function is the seam that lets the
 * client be tested with zero network.
 */
export type ChatFn = (req: ChatFnRequest) => Promise<ChatFnResponse>;

export interface GenerateStructuredArgs {
  /** Optional system prompt, sent as the first message. */
  system?: string;
  /** The user prompt. */
  prompt: string;
  /** Retries after the first attempt. Default 2 (so up to 3 attempts total). */
  maxRetries?: number;
}

export interface LlmClient {
  /**
   * Ask the model for output matching `schema`. Constrains the model with the
   * schema's JSON Schema and `temperature: 0`, validates the reply with the
   * SAME schema, and retries — feeding Zod issues back — until it validates or
   * retries are exhausted (then throws `TerrabaseError('LLM_INVALID_OUTPUT')`).
   */
  generateStructured<T>(schema: z.ZodType<T>, args: GenerateStructuredArgs): Promise<T>;
}

const DEFAULT_MAX_RETRIES = 2;

/** Format Zod issues as `path: message` lines for model-directed feedback. */
function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .map((i) => {
      const path = i.path.join('.');
      return path ? `${path}: ${i.message}` : i.message;
    })
    .join('; ');
}

type ParseOutcome<T> = { ok: true; value: T } | { ok: false; feedback: string };

function tryParse<T>(schema: z.ZodType<T>, content: string): ParseOutcome<T> {
  let json: unknown;
  try {
    json = JSON.parse(content);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      feedback: `Your previous reply was not valid JSON (${message}). Respond with ONLY a single JSON object matching the schema — no prose, no markdown fences.`,
    };
  }
  const result = schema.safeParse(json);
  if (result.success) return { ok: true, value: result.data };
  return {
    ok: false,
    feedback: `Your JSON did not match the required schema. Issues: ${formatZodIssues(result.error)}. Return ONLY the corrected JSON object.`,
  };
}

export function createLlmClient(opts: { chat: ChatFn; model: string }): LlmClient {
  const { chat, model } = opts;

  return {
    async generateStructured<T>(schema: z.ZodType<T>, args: GenerateStructuredArgs): Promise<T> {
      const format = zodToJsonSchema(schema);
      // Clamp: a negative maxRetries must never mean "run zero attempts and fail
      // closed without ever calling the model" — at minimum we make one attempt.
      const maxRetries = Math.max(0, args.maxRetries ?? DEFAULT_MAX_RETRIES);

      const messages: ChatMessage[] = [];
      if (args.system !== undefined) messages.push({ role: 'system', content: args.system });
      messages.push({ role: 'user', content: args.prompt });

      let lastFeedback = '';
      for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        const res = await chat({ model, messages, format, options: { temperature: 0 } });
        // Guard the transport contract: a malformed response (no `message`, or a
        // non-string `content`) is treated as a parse failure that feeds the
        // retry loop — never a raw TypeError the caller can't classify.
        const content = res?.message?.content;
        if (typeof content !== 'string') {
          lastFeedback =
            'The transport returned a malformed response with no `message.content` string.';
          messages.push({
            role: 'user',
            content:
              'Your previous reply was missing or malformed. Respond with ONLY a single JSON object matching the schema — no prose, no markdown fences.',
          });
          continue;
        }
        const outcome = tryParse(schema, content);
        if (outcome.ok) return outcome.value;

        lastFeedback = outcome.feedback;
        // Echo the model's bad reply, then a corrective instruction, so a small
        // local model can converge on the next attempt.
        messages.push({ role: 'assistant', content });
        messages.push({ role: 'user', content: outcome.feedback });
      }

      throw new TerrabaseError(
        'LLM_INVALID_OUTPUT',
        `LLM did not return valid structured output after ${maxRetries + 1} attempt(s).`,
        { lastFeedback },
      );
    },
  };
}
