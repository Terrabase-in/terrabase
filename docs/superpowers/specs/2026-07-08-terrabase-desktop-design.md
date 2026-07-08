# terrabase-v2 Desktop App — Design

**Date:** 2026-07-08
**Status:** Approved by delegation ("you decide and build")
**Codename / theme:** Strata

## 1. Goal

A native desktop application for terrabase-v2 — a GUI over the existing safety-gated
Postgres migration engine, inspired by the Meridian app's shape (a real desktop
window with a dashboard, not just an MCP client). The MCP server already exposes the
engine to AI tools; this app exposes it to a human directly.

The engine stays authoritative and unchanged: the app is a **frontend/client over the
existing `@terrabase-v2/*` packages**, never a reimplementation.

## 2. Framework decision

**Electron + Vite + React + TypeScript** (via `electron-vite`).

Rationale: the entire terrabase engine is Node/TypeScript (`libpg-query` WASM parser,
`pg`, `pg-safety`, `pg-migrate`, `ollama`, `zod`). Electron's main process is a Node
runtime, so it can `import` those packages directly and call `analyze()` in-process
with zero reimplementation. Meridian uses Tauri because it is Rust-native; a Tauri
port here would require packaging a Node **sidecar** (repackaging the whole engine as a
compiled binary + cross-process IPC) — strictly more machinery for no benefit at this
stage. Tauri remains a future option purely to shrink the bundle.

Alternatives considered:
- **Tauri + Node sidecar** — smaller bundle, but must package/ship Node and bridge to
  it; high complexity, worse first-run. Deferred.
- **Local web app (Vite + Fastify)** — simplest, but not a real desktop app (no window,
  menu, tray, packaged `.app`). Rejected for not meeting "desktop app like Meridian".

## 3. Architecture

```
apps/desktop/
  main/     Electron main (Node). Owns the engine + DB pool. IPC handlers.
    index.ts     window lifecycle, menu, IPC registration
    bridge.ts    thin wrappers over @terrabase-v2/* (analyze, config, db ops, ledger)
  preload/  contextBridge → window.terrabase (typed, no Node exposed to renderer)
    index.ts
    api.d.ts     shared TerrabaseApi type (imported by renderer)
  renderer/ React UI (Vite). No Node access; talks only via window.terrabase.
    App.tsx, theme.css, components/*, lib/api.ts
  test/     vitest over bridge.ts (pure engine logic, no Electron)
```

**Security:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox` where
possible. The renderer never touches Node/`pg` directly — every capability is a
named, typed IPC channel exposed through the preload contextBridge.

**Data flow (Propose):** renderer SQL editor → `window.terrabase.analyze(sql, opts)`
→ preload `ipcRenderer.invoke('analyze', …)` → main `bridge.analyze()` →
`@terrabase-v2/pg-safety analyze()` → `SafetyReport` back to the renderer → rendered
as the Safety Report view. This path needs **no database and no Ollama**.

**Graceful degradation:** DB-backed channels (inspect/explain/advise/apply/ledger)
return a typed `NO_DATABASE` result when no DSN is configured, exactly mirroring the
MCP server. The UI shows an empty/CTA state rather than erroring.

## 4. IPC surface (bridge channels)

| Channel | Needs DB | Wraps |
|---|---|---|
| `getConfig` | no | `loadConfig` (redacted) |
| `analyze` | no | `pg-safety.analyze(sql, {pgVersion, inTransaction})` |
| `propose` | no | analyze + mint proposalId/approvalToken (in-memory store) |
| `testConnection` | yes | `pg.Pool` connect + `SELECT version()` |
| `listLedger` | yes | `SELECT … FROM` the audit ledger |
| `apply` | yes | `pg-migrate` gated apply (proposalId + token) |
| `explain` | yes | `EXPLAIN (FORMAT JSON)` |
| `adviseIndex` | yes | `pg-advisor` |

v1 fully wires `getConfig`, `analyze`, `propose`, `testConnection`, `listLedger`.
`apply`/`explain`/`adviseIndex` are wired to the engine and surfaced as the DB
connects (progressive disclosure); each is independently testable.

## 5. Screens (v1)

1. **Propose** (default, works offline): a monospace SQL editor + PG-version selector +
   in-transaction toggle → **Analyze**. Result: a **Safety Report** — a verdict badge
   (`ok`/`info`/`warn`/`block`), statement count, and a list of diagnostics grouped by
   statement, each showing severity chip, `ruleId`, title, message, and the safe-rewrite
   suggestion. When a DB is connected, an **Apply** action appears, gated on the verdict.
2. **History**: the append-only audit ledger as a table (id, verdict, status, applied_at,
   checksum). Empty-state with a "connect a database" CTA when offline.
3. **Settings**: DSN (password redacted in display), PG version, read-only toggle, Ollama
   host/model, **Test connection** button showing detected server version.

## 6. Theme — "Strata"

Dark-first, calm, on-device dev-tool aesthetic. Light variant via `prefers-color-scheme`
and a manual toggle.

- Surfaces: near-black base, layered slate panels, soft hairline borders.
- Signature accent: teal (interactive elements, focus rings).
- **Verdict-semantic palette (core product signal):** `ok`=emerald, `info`=sky,
  `warn`=amber, `block`=rose. Used consistently for badges, chips, and left-borders.
- Type: system UI for chrome; monospace (`ui-monospace`) for SQL and diagnostics.
- Rounded corners (~10px), generous spacing, subtle elevation.

Implemented as CSS custom properties in `theme.css` (`--surface-*`, `--accent`,
`--verdict-ok|info|warn|block`), themable via a `data-theme` attribute on `:root`.

## 7. Testing

- **bridge.ts** unit-tested with vitest (no Electron): analyze a dangerous migration and
  assert `verdict==='block'` with the expected `ruleId`s; assert `propose` mints a token;
  assert DB channels return `NO_DATABASE` when unconfigured. Reuses the existing engine's
  guarantees.
- Manual smoke: `electron-vite dev` launches the window; Propose flow analyzed live.
- Not TDD-ing the React view layer (impractical for GUI); logic lives in the tested bridge.

## 8. Build & run

- `pnpm --filter @terrabase-v2/desktop dev` — electron-vite dev (HMR).
- `pnpm --filter @terrabase-v2/desktop build` — bundle main/preload/renderer.
- Packaging to `.dmg`/`.app` (electron-builder) is a follow-up; not in v1.

## 9. Out of scope (v1)

Tray/daemon (Meridian-style background capture), auto-update, notarized packaging,
multi-engine (MySQL/etc.), the LLM `intent` drafting screen (Ollama optional), and the
EXPLAIN plan visualization (pev2) — all deferred to follow-ups.
