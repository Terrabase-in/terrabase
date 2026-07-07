import { describe, it, expect } from 'vitest';
import {
  redactDsn,
  safeConnectionInfo,
  parsePgMajor,
  atLeast,
  summarize,
  loadConfig,
  type Diagnostic,
} from '../src/index.js';

describe('redactDsn', () => {
  it('masks the password in URL-form DSNs', () => {
    expect(redactDsn('postgres://alice:s3cr3t@db.example.com:5432/app')).toBe(
      'postgres://alice:***@db.example.com:5432/app',
    );
  });

  it('masks the password in keyword-form DSNs', () => {
    expect(redactDsn('host=localhost user=bob password=hunter2 dbname=app')).toBe(
      'host=localhost user=bob password=*** dbname=app',
    );
  });

  it('leaves passwordless DSNs untouched', () => {
    expect(redactDsn('postgres://localhost:5432/app')).toBe('postgres://localhost:5432/app');
  });

  it('never returns the raw password even on odd input', () => {
    const out = redactDsn('postgres://u:p@h/d');
    expect(out).not.toContain(':p@');
  });

  it('masks every password when a message contains multiple URL DSNs', () => {
    const out = redactDsn(
      'connect failed for postgres://u:PWA@h1:5432/db then postgres://u:PWB@h2:5432/db',
    );
    expect(out).not.toContain('PWA');
    expect(out).not.toContain('PWB');
  });

  it('masks every password when a message contains multiple keyword DSNs', () => {
    const out = redactDsn('host=a password=aaa dbname=x | host=b password=bbb dbname=y');
    expect(out).not.toContain('aaa');
    expect(out).not.toContain('bbb');
  });
});

describe('safeConnectionInfo', () => {
  it('extracts non-secret parts and omits the password', () => {
    const info = safeConnectionInfo('postgres://alice:s3cr3t@db.example.com:5432/app');
    expect(info).toEqual({
      host: 'db.example.com',
      port: '5432',
      database: 'app',
      user: 'alice',
    });
    expect(JSON.stringify(info)).not.toContain('s3cr3t');
  });
});

describe('parsePgMajor', () => {
  it('parses version() strings', () => {
    expect(parsePgMajor('PostgreSQL 16.2 on x86_64-pc-linux-gnu')).toBe(16);
  });
  it('parses bare majors and major.minor', () => {
    expect(parsePgMajor('15')).toBe(15);
    expect(parsePgMajor('16.4')).toBe(16);
  });
  it('handles legacy 9.x', () => {
    expect(parsePgMajor('9.6.24')).toBe(9);
  });
  it('parses server_version_num integers', () => {
    expect(parsePgMajor(160002)).toBe(16);
  });
  it('falls back to the default for garbage', () => {
    expect(parsePgMajor('not-a-version')).toBe(16);
  });
});

describe('atLeast', () => {
  it('compares majors', () => {
    expect(atLeast(16, 11)).toBe(true);
    expect(atLeast(10, 11)).toBe(false);
  });
});

describe('summarize', () => {
  const d = (severity: Diagnostic['severity']): Diagnostic => ({
    ruleId: 'x',
    severity,
    title: 't',
    message: 'm',
    statementIndex: 0,
  });

  it('reports ok when there are no diagnostics', () => {
    const r = summarize([], 3);
    expect(r).toMatchObject({ ok: true, verdict: 'ok', statementCount: 3 });
  });

  it('takes the worst severity as the verdict', () => {
    const r = summarize([d('info'), d('block'), d('warn')], 1);
    expect(r.verdict).toBe('block');
    expect(r.ok).toBe(false);
  });

  it('is ok when only warn/info are present', () => {
    const r = summarize([d('info'), d('warn')], 1);
    expect(r.verdict).toBe('warn');
    expect(r.ok).toBe(true);
  });
});

describe('loadConfig', () => {
  it('applies defaults for an empty environment', () => {
    const cfg = loadConfig({});
    expect(cfg.databaseUrl).toBeUndefined();
    expect(cfg.pgVersion).toBe(16);
    expect(cfg.ollamaModel).toBe('qwen2.5-coder:7b');
    expect(cfg.readOnly).toBe(false);
    expect(cfg.lockTimeoutMs).toBe(5000);
  });

  it('reads and coerces provided values', () => {
    const cfg = loadConfig({
      TERRABASE_DATABASE_URL: 'postgres://localhost/app',
      TERRABASE_PG_VERSION: '15.3',
      TERRABASE_READ_ONLY: 'true',
      TERRABASE_STATEMENT_TIMEOUT_MS: '90000',
    });
    expect(cfg.databaseUrl).toBe('postgres://localhost/app');
    expect(cfg.pgVersion).toBe(15);
    expect(cfg.readOnly).toBe(true);
    expect(cfg.statementTimeoutMs).toBe(90000);
  });
});
