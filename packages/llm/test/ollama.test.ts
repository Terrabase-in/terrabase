import { describe, it, expect } from 'vitest';
import { NoLlmError } from '@terrabase-v2/core';
import { ollamaChat, type OllamaLike } from '../src/ollama.js';

describe('ollamaChat', () => {
  it('maps an ECONNREFUSED-like transport failure to NoLlmError', async () => {
    const client: OllamaLike = {
      chat() {
        return Promise.reject(Object.assign(new Error('fetch failed'), { code: 'ECONNREFUSED' }));
      },
    };
    const chat = ollamaChat({ host: 'http://127.0.0.1:11434' }, { client });

    await expect(
      chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toBeInstanceOf(NoLlmError);
  });

  it('maps a nested fetch-failed cause to NoLlmError', async () => {
    const client: OllamaLike = {
      chat() {
        return Promise.reject(
          Object.assign(new TypeError('fetch failed'), {
            cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
          }),
        );
      },
    };
    const chat = ollamaChat({ host: 'http://127.0.0.1:11434' }, { client });
    await expect(
      chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toBeInstanceOf(NoLlmError);
  });

  it('rethrows non-connection errors unchanged (fail-closed but not mislabelled)', async () => {
    const apiError = new Error('model "nope" not found');
    const client: OllamaLike = {
      chat() {
        return Promise.reject(apiError);
      },
    };
    const chat = ollamaChat({ host: 'http://127.0.0.1:11434' }, { client });
    await expect(chat({ model: 'nope', messages: [{ role: 'user', content: 'hi' }] })).rejects.toBe(
      apiError,
    );
  });

  it('does NOT treat a real API error whose message merely contains "network" as NoLlmError', async () => {
    // A genuine DB/API error surfaced by Ollama — the word "network" appears in
    // the payload but the host clearly responded. Must propagate, not be masked.
    const apiError = new Error('column "network" does not exist');
    const client: OllamaLike = {
      chat() {
        return Promise.reject(apiError);
      },
    };
    const chat = ollamaChat({ host: 'http://127.0.0.1:11434' }, { client });
    await expect(chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] })).rejects.toBe(
      apiError,
    );
  });

  it('does NOT treat an error carrying a numeric status_code as NoLlmError (a response came back)', async () => {
    // ollama's ResponseError carries `status_code` — proof the host answered.
    // Even a message that would otherwise match a connection phrase must not be
    // reclassified as a connection failure.
    const responseError = Object.assign(new Error('fetch failed'), { status_code: 404 });
    const client: OllamaLike = {
      chat() {
        return Promise.reject(responseError);
      },
    };
    const chat = ollamaChat({ host: 'http://127.0.0.1:11434' }, { client });
    await expect(chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] })).rejects.toBe(
      responseError,
    );
  });

  it('maps a pure ECONNREFUSED-shaped error (no status) to NoLlmError', async () => {
    const connErr = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:11434'), {
      code: 'ECONNREFUSED',
    });
    const client: OllamaLike = {
      chat() {
        return Promise.reject(connErr);
      },
    };
    const chat = ollamaChat({ host: 'http://127.0.0.1:11434' }, { client });
    await expect(
      chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toBeInstanceOf(NoLlmError);
  });

  it('forwards a successful response and passes format + options through', async () => {
    let seen: unknown;
    const client: OllamaLike = {
      chat(req) {
        seen = req;
        return Promise.resolve({
          message: { role: 'assistant', content: '{"ok":true}' },
        } as Awaited<ReturnType<OllamaLike['chat']>>);
      },
    };
    const chat = ollamaChat({ host: 'http://127.0.0.1:11434' }, { client });

    const res = await chat({
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      format: { type: 'object' },
      options: { temperature: 0 },
    });

    expect(res.message.content).toBe('{"ok":true}');
    expect(seen).toMatchObject({
      model: 'm',
      stream: false,
      format: { type: 'object' },
      options: { temperature: 0 },
    });
  });
});
