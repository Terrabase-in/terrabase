# Contributing to terrabase

First off — thank you for taking the time to contribute. terrabase is an
LLM-assisted, **safety-gated** Postgres migration engine, and its whole reason
for existing is that a deterministic rule engine — not a model — is the safety
authority. Contributions that keep that invariant intact are very welcome.

> The LLM proposes, the rules decide.

## Ways to contribute

- **Report a bug** — open an issue with the *Bug report* template. A failing
  test or a minimal SQL reproduction is worth a thousand words.
- **Propose a safety rule** — the heart of the project is the 30-rule
  deterministic analyzer in `packages/pg-safety`. New rules must be derived from
  the parser AST, be deterministic, and ship with tests.
- **Improve the tooling** — the MCP server (`apps/mcp-server`) and the Strata
  desktop app (`apps/desktop`) are both fair game.
- **Docs** — design specs live in `docs/`. Corrections and clarifications help.

## Development setup

Requirements: **Node ≥ 22** and **pnpm ≥ 10** (see `.nvmrc` / `package.json`
`engines`). Docker is optional — integration tests auto-skip without it.

```bash
pnpm install
pnpm build          # tsup builds every package
pnpm typecheck      # tsc --noEmit, strict
pnpm lint           # eslint
pnpm test           # vitest; Docker-backed tests auto-skip when unavailable
```

Run the pieces:

```bash
pnpm mcp                                   # MCP server over stdio
pnpm --filter @terrabase-v2/desktop dev    # Strata desktop app (Electron)
```

Copy `.env.example` to `.env` for local configuration. **Never commit real
secrets** — only `.env.example` is tracked, and DSN passwords are redacted
before any logging.

## Pull request checklist

1. **Branch** off `main`. Use a descriptive name (`feat/…`, `fix/…`, `docs/…`).
2. **Keep it focused.** One logical change per PR.
3. **Add tests.** New behavior — especially any safety rule — needs coverage.
   Unit tests are the backbone; they must run everywhere without Docker.
4. **Green locally.** `pnpm build && pnpm typecheck && pnpm lint && pnpm test`
   must pass before you push. CI runs the same on every PR.
5. **Conventional Commits.** Subject line like `feat(pg-safety): …`,
   `fix(mcp): …`, `docs: …`. This keeps the history readable and release notes
   automatable.
6. **Fill in the PR template** and link any related issue.

A maintainer will review. CI must be green and conversations resolved before a
PR is merged into `main`.

## The one rule that is not negotiable

The LLM is **advisory only**. No code path may let a model's output bypass,
weaken, or override the deterministic analyzer, the two-phase approval flow, or
the append-only audit ledger. PRs that blur this line will be asked to change.

## Code of Conduct

This project adheres to the [Contributor Covenant](CODE_OF_CONDUCT.md). By
participating, you are expected to uphold it.

## License

By contributing, you agree that your contributions will be licensed under the
[Apache License 2.0](LICENSE), the same license that covers the project.
