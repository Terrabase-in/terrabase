import { describe, it, expect } from 'vitest';
import { ParseError } from '@terrabase-v2/core';
import { splitStatements } from '../src/statements.js';

describe('splitStatements (real Postgres parser via @terrabase-v2/pg-ast)', () => {
  it('splits multiple statements and trims each, dropping empties', async () => {
    await expect(splitStatements('SELECT 1;;  SELECT 2;')).resolves.toEqual([
      'SELECT 1',
      'SELECT 2',
    ]);
  });

  it('keeps a trailing statement with no terminating semicolon', async () => {
    await expect(splitStatements('CREATE TABLE t (id int);\nDROP TABLE t')).resolves.toEqual([
      'CREATE TABLE t (id int)',
      'DROP TABLE t',
    ]);
  });

  // F2: the hand-rolled lexer mis-split E-strings/backslash escapes. The real
  // parser handles the backslash escape inside E'...' correctly.
  it("treats E'\\';' as ONE statement (backslash-escaped quote inside an E-string)", async () => {
    await expect(splitStatements("SELECT E'\\';' AS x;")).resolves.toEqual(["SELECT E'\\';' AS x"]);
  });

  it("treats E'\\'' ; DROP TABLE secret; as TWO statements", async () => {
    await expect(splitStatements("SELECT E'\\'' ; DROP TABLE secret;")).resolves.toEqual([
      "SELECT E'\\''",
      'DROP TABLE secret',
    ]);
  });

  it('does not split on a semicolon inside a single-quoted string', async () => {
    await expect(splitStatements("INSERT INTO t VALUES ('a;b'); SELECT 1")).resolves.toEqual([
      "INSERT INTO t VALUES ('a;b')",
      'SELECT 1',
    ]);
  });

  it('does not split on a semicolon inside a dollar-quoted body', async () => {
    const fn = `CREATE FUNCTION f() RETURNS int AS $$ BEGIN; RETURN 1; END; $$ LANGUAGE plpgsql`;
    await expect(splitStatements(`${fn}; SELECT 1`)).resolves.toEqual([fn, 'SELECT 1']);
  });

  it('resolves to [] for comment-only input (no executable statements)', async () => {
    await expect(splitStatements('-- just a comment')).resolves.toEqual([]);
    await expect(splitStatements('/* block */')).resolves.toEqual([]);
  });

  it('rejects with ParseError on empty / whitespace-only input', async () => {
    await expect(splitStatements('')).rejects.toBeInstanceOf(ParseError);
    await expect(splitStatements('   \n\t ')).rejects.toBeInstanceOf(ParseError);
  });

  it('rejects with ParseError on syntactically invalid SQL', async () => {
    await expect(splitStatements('THIS IS NOT SQL')).rejects.toBeInstanceOf(ParseError);
  });
});
