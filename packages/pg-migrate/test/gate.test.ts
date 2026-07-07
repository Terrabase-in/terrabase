import { describe, it, expect } from 'vitest';
import { ReadOnlyError, TerrabaseError, type SafetyReport } from '@terrabase-v2/core';
import { gate } from '../src/gate.js';

function report(verdict: SafetyReport['verdict']): SafetyReport {
  return { ok: verdict !== 'block', verdict, diagnostics: [], statementCount: 1 };
}

const TOKEN = 'approval-token-123';

function codeOf(fn: () => void): string {
  try {
    fn();
  } catch (err) {
    if (err instanceof TerrabaseError) return err.code;
    return `threw:${(err as Error).name}`;
  }
  return 'no-throw';
}

describe('gate — read-only always refuses first', () => {
  for (const verdict of ['ok', 'info', 'warn', 'block'] as const) {
    it(`readOnly + ${verdict} → ReadOnlyError`, () => {
      expect(() =>
        gate(report(verdict), { force: true, approvalToken: TOKEN, readOnly: true }),
      ).toThrow(ReadOnlyError);
    });
  }
});

describe('gate — verdict truth table (writable)', () => {
  const cases: Array<{
    verdict: SafetyReport['verdict'];
    force: boolean;
    token: boolean;
    expected: string;
  }> = [
    { verdict: 'ok', force: false, token: false, expected: 'no-throw' },
    { verdict: 'info', force: false, token: false, expected: 'no-throw' },

    { verdict: 'warn', force: false, token: false, expected: 'APPROVAL_REQUIRED' },
    { verdict: 'warn', force: true, token: false, expected: 'APPROVAL_REQUIRED' },
    { verdict: 'warn', force: false, token: true, expected: 'no-throw' },

    { verdict: 'block', force: false, token: false, expected: 'BLOCKED_BY_SAFETY' },
    { verdict: 'block', force: false, token: true, expected: 'BLOCKED_BY_SAFETY' },
    { verdict: 'block', force: true, token: false, expected: 'APPROVAL_REQUIRED' },
    { verdict: 'block', force: true, token: true, expected: 'no-throw' },
  ];

  for (const c of cases) {
    it(`${c.verdict} force=${c.force} token=${c.token} → ${c.expected}`, () => {
      const opts = {
        force: c.force,
        readOnly: false,
        ...(c.token ? { approvalToken: TOKEN } : {}),
      };
      expect(codeOf(() => gate(report(c.verdict), opts))).toBe(c.expected);
    });
  }
});

describe('gate — an empty-string token does not count as approval', () => {
  it('warn + empty token → APPROVAL_REQUIRED', () => {
    expect(codeOf(() => gate(report('warn'), { force: false, readOnly: false, approvalToken: '' }))).toBe(
      'APPROVAL_REQUIRED',
    );
  });
});

describe('gate — expectedToken binds the approval to this proposal (F3)', () => {
  it('block + force + matching token → no-throw', () => {
    expect(
      codeOf(() =>
        gate(report('block'), {
          force: true,
          readOnly: false,
          approvalToken: TOKEN,
          expectedToken: TOKEN,
        }),
      ),
    ).toBe('no-throw');
  });

  it('block + force + wrong token → APPROVAL_REQUIRED (a replayed/other token is refused)', () => {
    expect(
      codeOf(() =>
        gate(report('block'), {
          force: true,
          readOnly: false,
          approvalToken: 'token-for-a-different-proposal',
          expectedToken: TOKEN,
        }),
      ),
    ).toBe('APPROVAL_REQUIRED');
  });

  it('block + force + token of a different length → APPROVAL_REQUIRED (length mismatch = no match)', () => {
    expect(
      codeOf(() =>
        gate(report('block'), {
          force: true,
          readOnly: false,
          approvalToken: 'short',
          expectedToken: TOKEN,
        }),
      ),
    ).toBe('APPROVAL_REQUIRED');
  });

  it('warn + matching token → no-throw', () => {
    expect(
      codeOf(() =>
        gate(report('warn'), {
          force: false,
          readOnly: false,
          approvalToken: TOKEN,
          expectedToken: TOKEN,
        }),
      ),
    ).toBe('no-throw');
  });

  it('warn + wrong token → APPROVAL_REQUIRED', () => {
    expect(
      codeOf(() =>
        gate(report('warn'), {
          force: false,
          readOnly: false,
          approvalToken: 'nope',
          expectedToken: TOKEN,
        }),
      ),
    ).toBe('APPROVAL_REQUIRED');
  });

  it('block (not forced) + matching token → BLOCKED_BY_SAFETY (force is still required first)', () => {
    expect(
      codeOf(() =>
        gate(report('block'), {
          force: false,
          readOnly: false,
          approvalToken: TOKEN,
          expectedToken: TOKEN,
        }),
      ),
    ).toBe('BLOCKED_BY_SAFETY');
  });

  it('undefined expectedToken preserves presence-only behavior (warn + any non-empty token → no-throw)', () => {
    expect(
      codeOf(() =>
        gate(report('warn'), { force: false, readOnly: false, approvalToken: 'anything' }),
      ),
    ).toBe('no-throw');
  });
});
