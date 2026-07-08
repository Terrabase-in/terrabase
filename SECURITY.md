# Security Policy

terrabase gates writes to production databases. We take security seriously and
appreciate responsible disclosure.

## Supported versions

The project is pre-1.0 and moves fast. Security fixes are applied to `main` and
the latest release. Older tags are not maintained.

| Version | Supported |
| ------- | --------- |
| `main` / latest release | ✅ |
| older | ❌ |

## Reporting a vulnerability

**Please do not open a public issue for security vulnerabilities.**

Instead, report privately via one of:

- GitHub's [private vulnerability reporting](https://github.com/Terrabase-in/terrabase/security/advisories/new)
  (preferred), or
- email **security@terrabase.in**

Please include:

- a description of the issue and its impact,
- steps to reproduce (a minimal SQL or config reproduction is ideal),
- affected version / commit, and
- any suggested remediation.

We aim to acknowledge reports within **72 hours** and to provide a remediation
timeline after triage. We will credit reporters who wish to be named once a fix
ships.

## Scope — what we care about most

Because terrabase's entire purpose is safety, the highest-severity classes are:

- **Safety-gate bypass** — any input (LLM-drafted or raw) that causes a
  dangerous migration to be classified as safe, or that bypasses the two-phase
  approval flow or the append-only audit ledger.
- **Secret leakage** — a DSN password or credential appearing in logs, error
  messages, activity records, or the MCP transcript. Redaction is a hard
  invariant.
- **SQL/command injection** beyond the intended, analyzed migration path.
- **Approval-token forgery or replay** in `apply_migration`.

## Out of scope

- Vulnerabilities in a database you point terrabase at (that is the DBA's
  domain).
- Issues requiring a compromised local machine or a malicious operator who
  already holds apply privileges.
- Denial of service from intentionally pathological SQL you submit yourself.
