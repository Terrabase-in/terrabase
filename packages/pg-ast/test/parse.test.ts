import { describe, it, expect } from 'vitest';
import { ParseError } from '@terrabase-v2/core';
import { parseStatements } from '../src/parse.js';
import { isDropStmt, isCreateStmt } from '../src/nodes.js';

describe('parseStatements', () => {
  it('parses a single statement with its source slice', async () => {
    const stmts = await parseStatements('DROP TABLE foo;');
    expect(stmts).toHaveLength(1);
    expect(stmts[0]?.index).toBe(0);
    expect(stmts[0]?.sql).toBe('DROP TABLE foo');
    expect(isDropStmt(stmts[0]?.node)).toBe(true);
  });

  it('splits multiple statements and preserves per-statement source slices', async () => {
    const sql = 'CREATE TABLE t (id int); DROP TABLE IF EXISTS foo CASCADE;';
    const stmts = await parseStatements(sql);
    expect(stmts).toHaveLength(2);

    expect(stmts[0]?.sql).toBe('CREATE TABLE t (id int)');
    expect(isCreateStmt(stmts[0]?.node)).toBe(true);
    expect(stmts[0]?.index).toBe(0);

    expect(stmts[1]?.sql).toBe('DROP TABLE IF EXISTS foo CASCADE');
    expect(isDropStmt(stmts[1]?.node)).toBe(true);
    expect(stmts[1]?.index).toBe(1);
  });

  it('skips empty statements between stray semicolons', async () => {
    const stmts = await parseStatements('SELECT 1;;  SELECT 2;');
    expect(stmts).toHaveLength(2);
  });

  it('slices statements by UTF-8 byte offset, not UTF-16 code units', async () => {
    const sql = "SELECT 'héllo wörld 日本語 emoji 🎉 test';\nDROP TABLE foo;";
    const stmts = await parseStatements(sql);
    expect(stmts).toHaveLength(2);
    expect(stmts[1]?.sql).toBe('DROP TABLE foo');
    expect(isDropStmt(stmts[1]?.node)).toBe(true);
  });

  it('resolves to an empty array for comment-only input', async () => {
    const stmts = await parseStatements('-- just a comment');
    expect(stmts).toEqual([]);
  });

  it('throws a ParseError with position details on invalid SQL', async () => {
    await expect(parseStatements('DROP TABLE FROM;')).rejects.toThrow(ParseError);

    try {
      await parseStatements('DROP TABLE FROM;');
      throw new Error('expected parseStatements to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(ParseError);
      const parseErr = err as ParseError;
      expect(parseErr.message).toMatch(/syntax error/i);
      expect(parseErr.details?.['cursorPosition']).toBe(11);
    }
  });

  it('throws a ParseError for empty input', async () => {
    await expect(parseStatements('   ')).rejects.toThrow(ParseError);
  });
});
