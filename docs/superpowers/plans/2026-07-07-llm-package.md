# Plan — `@terrabase-v2/llm`

_Date: 2026-07-07. Branch: `build/llm`. Area 8 of the terrabase-v2 build._

## Goal

Ship the advisory LLM layer: an Ollama structured-output client that drafts Postgres
migration SQL from natural-language intent, constrained by a JSON schema derived from a Zod
schema, validated with the **same** Zod schema at the boundary, with a retry-on-Zod-error loop
so small local models converge. The LLM is **advisory only** — never the safety authority. It
must **fail closed**: unreachable Ollama → `NoLlmError`; invalid output after retries →
`TerrabaseError('LLM_INVALID_OUTPUT')`.

## Architecture

```
src/schema.ts   zodToJsonSchema(schema) -> JSON Schema object (wraps z.toJSONSchema)
src/client.ts   ChatFn type + createLlmClient({chat,model}) -> LlmClient.generateStructured()
                  - format = JSON schema, options.temperature = 0
                  - JSON.parse -> schema.parse; on failure retry feeding Zod issues back
                  - exhausted retries -> TerrabaseError('LLM_INVALID_OUTPUT')
src/ollama.ts   ollamaChat({host}) -> real ChatFn from `new Ollama({host}).chat`;
                  connection errors (ECONNREFUSED / fetch failed) -> NoLlmError
src/draft.ts    draftMigration(client,{intent,schemaContext?,pgVersion?}) -> {sql,rationale?}
                  builds safety system prompt + intent prompt, calls generateStructured.
                  Output is ADVISORY and MUST be re-analyzed by pg-safety before apply.
src/index.ts    public exports
```

Dependency injection is the seam that makes unit tests run offline: the client depends on an
injectable `ChatFn`, not on Ollama. Tests pass fake `ChatFn`s (canned valid / invalid /
throwing). `ollamaChat` optionally accepts an injected ollama-like client so its
error-mapping is testable without a network.

## Tech Stack

- `ollama` ^0.5.11 (resolved 0.5.18) — transport. `new Ollama({host}).chat({model,messages,format,options})`.
- `zod` ^4.4.3 — schema + `z.toJSONSchema` (built-in; **no** `zod-to-json-schema`).
- `@terrabase-v2/core` (workspace) — `NoLlmError`, `TerrabaseError`, `loadConfig`.
- tsup / vitest / tsc / eslint — same as sibling packages.

## Ground-truth note (verified against installed `.d.ts`, not guessed)

- `node_modules/.pnpm/ollama@0.5.18`: `ChatRequest = { model: string; messages?: Message[];
stream?: boolean; format?: string | object; options?: Partial<Options> }`;
  `Message = { role: string; content: string; ... }`; `ChatResponse.message.content: string`;
  `Options.temperature: number`; `class Ollama { constructor(config?: Partial<Config>) }`,
  `Config.host: string`; `chat` overloaded, `stream?: false` -> `Promise<ChatResponse>`.
- `node_modules/.pnpm/zod@4.4.3`: `z.toJSONSchema(schema)` is a function returning a draft-2020-12
  JSON Schema object with `type/properties/required/additionalProperties`. **Used the built-in.**

## Context

- Spec §7: no Ollama here -> `propose_migration` with `intent` returns a typed error telling the
  caller to pass `sql` directly. `NoLlmError`'s default message already says exactly that.
- Non-negotiables: TS strict, no `any`, validate at boundary with Zod, no secrets in logs,
  LLM advisory only, fail closed.
- Environment: NO Ollama running. Unit tests MUST pass offline via fake `ChatFn`. One live
  round-trip test auto-skips (`describe.skipIf(!process.env.OLLAMA_LIVE_TEST)`).

## TDD tasks (unit by unit; red -> green)

1. **schema.ts** — test: `zodToJsonSchema` on a sample schema yields an object with
   `type:'object'` + `properties` + `required`. Impl wraps `z.toJSONSchema`.
2. **client.ts happy path** — fake `ChatFn` returns valid JSON matching schema -> returns parsed
   value; assert `format` passed and `options.temperature === 0`.
3. **client.ts retry** — invalid JSON, then schema-violating JSON, then valid -> returns valid;
   assert 3 calls and that a follow-up message carried the error feedback.
4. **client.ts exhaustion** — always invalid -> throws `TerrabaseError` code `LLM_INVALID_OUTPUT`.
5. **ollama.ts transport failure** — injected client whose `chat` throws an ECONNREFUSED-like
   error -> ChatFn throws `NoLlmError`. (Also: success path forwards the response.)
6. **draft.ts** — fake `ChatFn` returning `{sql,rationale}` -> `draftMigration` returns it;
   assert the prompt mentions the intent; document advisory-only.
7. **index.ts** — smoke test re-exports.
8. **live** — real Ollama round-trip, skipped unless `OLLAMA_LIVE_TEST`.
9. Green: `pnpm test` (units pass, live skips), `pnpm typecheck`, `pnpm lint`, `pnpm build`.
