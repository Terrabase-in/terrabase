<!--
Thanks for contributing to terrabase! Please fill this out so reviewers have
the context they need. Delete sections that don't apply.
-->

## What & why

<!-- What does this PR do, and what problem does it solve? Link the issue. -->

Closes #

## Type of change

- [ ] Bug fix (non-breaking change that fixes an issue)
- [ ] New feature (non-breaking change that adds functionality)
- [ ] New / changed **safety rule** (`packages/pg-safety`)
- [ ] Breaking change (fix or feature that changes existing behavior)
- [ ] Docs / chore / tooling

## How was this tested?

<!-- Commands run, new tests added, manual verification steps. -->

## Checklist

- [ ] `pnpm build && pnpm typecheck && pnpm lint && pnpm test` passes locally
- [ ] Added or updated tests for the change (safety-relevant changes **must**
      have tests that run without Docker)
- [ ] Conventional Commit subject line (e.g. `feat(pg-safety): …`)
- [ ] No secrets, DSNs, or credentials added to tracked files
- [ ] The LLM remains **advisory only** — this change does not let model output
      bypass or weaken the deterministic analyzer, approval flow, or audit ledger
