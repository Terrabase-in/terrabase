import { describe, it, expect } from 'vitest';
import { splitStatements } from '../src/statements.js';

describe('splitStatements', () => {
  it('returns [] for empty / whitespace / comment-only input', () => {
    expect(splitStatements('')).toEqual([]);
    expect(splitStatements('   \n\t ')).toEqual([]);
    expect(splitStatements('-- just a comment')).toEqual([]);
    expect(splitStatements('/* block */')).toEqual([]);
  });

  it('splits multiple statements and trims each, dropping empties', () => {
    expect(splitStatements('SELECT 1;;  SELECT 2;')).toEqual(['SELECT 1', 'SELECT 2']);
  });

  it('keeps a trailing statement with no terminating semicolon', () => {
    expect(splitStatements('CREATE TABLE t (id int);\nDROP TABLE t')).toEqual([
      'CREATE TABLE t (id int)',
      'DROP TABLE t',
    ]);
  });

  it('does not split on a semicolon inside a single-quoted string', () => {
    expect(splitStatements("INSERT INTO t VALUES ('a;b'); SELECT 1")).toEqual([
      "INSERT INTO t VALUES ('a;b')",
      'SELECT 1',
    ]);
  });

  it('handles doubled single-quote escapes inside strings', () => {
    expect(splitStatements("SELECT 'it''s; fine'; SELECT 2")).toEqual([
      "SELECT 'it''s; fine'",
      'SELECT 2',
    ]);
  });

  it('does not split on a semicolon inside a double-quoted identifier', () => {
    expect(splitStatements('CREATE TABLE "we;ird" (id int); SELECT 1')).toEqual([
      'CREATE TABLE "we;ird" (id int)',
      'SELECT 1',
    ]);
  });

  it('does not split on a semicolon inside a dollar-quoted body', () => {
    const fn = `CREATE FUNCTION f() RETURNS int AS $$ BEGIN; RETURN 1; END; $$ LANGUAGE plpgsql`;
    expect(splitStatements(`${fn}; SELECT 1`)).toEqual([fn, 'SELECT 1']);
  });

  it('does not split on a semicolon inside a tagged dollar-quoted body', () => {
    const body = `$tag$ a; b; c $tag$`;
    expect(splitStatements(`SELECT ${body}; SELECT 2`)).toEqual([`SELECT ${body}`, 'SELECT 2']);
  });

  it('ignores semicolons inside line and block comments (comments collapse to space)', () => {
    expect(splitStatements('SELECT 1; -- a; b\nSELECT 2 /* c; d */; SELECT 3')).toEqual([
      'SELECT 1',
      'SELECT 2',
      'SELECT 3',
    ]);
  });

  it('collapses a comment to a space so adjacent tokens stay separated', () => {
    expect(splitStatements('SELECT/**/1')).toEqual(['SELECT 1']);
  });
});
