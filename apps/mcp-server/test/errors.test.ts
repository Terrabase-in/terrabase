import { describe, it, expect, vi } from 'vitest';
import {
  NoDatabaseError,
  NoLlmError,
  ParseError,
  ReadOnlyError,
  TerrabaseError,
} from '@terrabase-v2/core';
import { MigrationApplyError } from '@terrabase-v2/pg-migrate';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { toToolError, toolSuccess } from '../src/errors.js';

function textOf(r: CallToolResult): string {
  return r.content.map((c) => (c.type === 'text' ? c.text : '')).join('');
}

describe('toToolError', () => {
  it('maps NoDatabaseError to a NO_DATABASE tool error', () => {
    const r = toToolError(new NoDatabaseError());
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('NO_DATABASE');
  });

  it('maps NoLlmError and keeps the guidance to pass sql', () => {
    const r = toToolError(new NoLlmError());
    expect(textOf(r)).toContain('NO_LLM');
    expect(textOf(r)).toMatch(/sql/i);
  });

  it('maps ParseError to PARSE_ERROR', () => {
    const r = toToolError(new ParseError('could not parse'));
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('PARSE_ERROR');
  });

  it('maps ReadOnlyError to READ_ONLY', () => {
    const r = toToolError(new ReadOnlyError());
    expect(textOf(r)).toContain('READ_ONLY');
  });

  it('maps MigrationApplyError including the SQLSTATE', () => {
    const r = toToolError(new MigrationApplyError('statement failed', '40001'));
    expect(textOf(r)).toContain('MIGRATION_APPLY_FAILED');
    expect(textOf(r)).toContain('40001');
  });

  it('does not leak internals for unknown errors', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = toToolError(new Error('postgres://u:supersecret@host/db exploded'));
    expect(textOf(r)).toBe('INTERNAL_ERROR: An unexpected error occurred.');
    expect(textOf(r)).not.toContain('supersecret');
    spy.mockRestore();
  });

  it('redacts DSN passwords embedded in typed error messages', () => {
    const r = toToolError(
      new TerrabaseError('NO_DATABASE', 'cannot reach postgres://u:supersecret@host/db'),
    );
    expect(textOf(r)).not.toContain('supersecret');
    expect(textOf(r)).toContain('***');
  });
});

describe('toolSuccess', () => {
  it('builds a structured, non-error result', () => {
    const r = toolSuccess('done', { a: 1 });
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toEqual({ a: 1 });
    expect(textOf(r)).toBe('done');
  });
});
