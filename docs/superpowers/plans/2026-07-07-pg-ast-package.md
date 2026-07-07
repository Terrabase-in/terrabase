# pg-ast Package Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `@terrabase-v2/pg-ast`, the package that turns raw SQL into a typed, per-statement Postgres AST that the rest of terrabase-v2 (starting with the `pg-safety` rule engine) can pattern-match over.

**Architecture:** `libpg-query` (WASM build of Postgres's own C parser) already gives 100%-fidelity parsing; this package is a thin, well-tested layer on top of it:

- `parseStatements(sql)` splits a (possibly multi-statement) SQL string into one entry per statement, each carrying its own AST node and exact source-text slice.
- `nodes.ts` provides typed guards (`isDropStmt`, `isAlterTableStmt`, ...) so callers can narrow the `Node` union without hand-rolling `'Tag' in node` checks everywhere.
- `walk.ts` provides a generic depth-first walker over the AST's tagged-union shape, for callers (like future safety rules) that need to find nodes nested arbitrarily deep (e.g. a volatile function call inside a `DEFAULT` expression).

**Tech Stack:** TypeScript (strict), `libpg-query` (MIT wrapper, BSD/PostgreSQL-licensed WASM parser — already declared as a dependency in `packages/pg-ast/package.json`), `vitest`, `@terrabase-v2/core` (for `ParseError`).

**Ground truth used while writing this plan:** every AST shape and error shape referenced below was captured by actually running `libpg-query`'s `parse()` against real SQL in this repo (`packages/pg-ast`, where the dependency is already installed and linked via pnpm workspaces). Do not "correct" these shapes from memory or docs — they are what the installed `libpg-query@17.7.3` actually returns.

---

## Context for the implementer

- This is package 2 of 7 remaining in the terrabase-v2 build. `packages/core` is already complete (types, `TerrabaseError`/`ParseError`, DSN redaction, config) — see `packages/core/src/index.ts` for what's importable from `@terrabase-v2/core`.
- `packages/pg-ast` is already scaffolded: `package.json` (with `libpg-query` and `@terrabase-v2/core` as dependencies), `tsconfig.json`, `tsup.config.ts` all exist and match `packages/core`'s conventions exactly. **Do not modify these three files.** Your job is only to create files under `packages/pg-ast/src/` and `packages/pg-ast/test/`.
- Root conventions (already in place, follow them): strict TypeScript (`tsconfig.base.json` — `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `exactOptionalPropertyTypes`, etc.), ESM everywhere (`type: "module"`, `.js` extensions in relative imports even though the source files are `.ts`), no comments except where a non-obvious WHY exists, tests live in `test/*.test.ts` per package (vitest's default discovery — no `vitest.config.ts` exists anywhere in this repo and you must not add one).
- `libpg-query`'s AST convention: every `Node`-typed field is serialized as a single-key object whose key is the PostgreSQL node type name in PascalCase, e.g. `{ "DropStmt": { ... } }`. Fields typed with a _concrete_ interface (like `RangeVar`) are **not** wrapped this way — they serialize as plain multi-key objects (`{ "relname": "foo", "inh": true, ... }`). This distinction is what makes the walker in Task 3 safe (see that task for the exact heuristic and why it doesn't misfire on `RangeVar`-shaped objects).
- Run every command from `packages/pg-ast/` (i.e. `cd packages/pg-ast` once at the start of the session — all commands below assume that cwd).

---

### Task 1: Typed node-tag guards

**Files:**

- Create: `packages/pg-ast/src/nodes.ts`
- Test: `packages/pg-ast/test/nodes.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// packages/pg-ast/test/nodes.test.ts
import { describe, it, expect } from 'vitest';
import { parse } from 'libpg-query';
import type { Node } from 'libpg-query';
import {
  nodeTag,
  isDropStmt,
  isAlterTableStmt,
  isAlterTableCmd,
  isIndexStmt,
  isRenameStmt,
  isCreateStmt,
  isTruncateStmt,
  isInsertStmt,
  isUpdateStmt,
} from '../src/nodes.js';

async function firstStmtNode(sql: string): Promise<Node> {
  const result = await parse(sql);
  const raw = result.stmts?.[0];
  if (!raw?.stmt) throw new Error('expected a parsed statement');
  return raw.stmt;
}

describe('nodeTag', () => {
  it('returns the sole tag key of a tagged AST node', async () => {
    const node = await firstStmtNode('DROP TABLE foo;');
    expect(nodeTag(node)).toBe('DropStmt');
  });

  it('throws on a node with no keys', () => {
    expect(() => nodeTag({} as Node)).toThrow(/tagged AST node/);
  });
});

describe('isDropStmt', () => {
  it('narrows DROP TABLE', async () => {
    const node = await firstStmtNode('DROP TABLE foo;');
    expect(isDropStmt(node)).toBe(true);
    if (isDropStmt(node)) {
      expect(node.DropStmt.removeType).toBe('OBJECT_TABLE');
    }
  });

  it('rejects non-drop statements', async () => {
    const node = await firstStmtNode('SELECT 1;');
    expect(isDropStmt(node)).toBe(false);
  });

  it('returns false for undefined', () => {
    expect(isDropStmt(undefined)).toBe(false);
  });
});

describe('isAlterTableStmt / isAlterTableCmd', () => {
  it('narrows ALTER TABLE and its sub-commands', async () => {
    const node = await firstStmtNode('ALTER TABLE bar ADD COLUMN baz int;');
    expect(isAlterTableStmt(node)).toBe(true);
    if (isAlterTableStmt(node)) {
      const cmd = node.AlterTableStmt.cmds?.[0];
      expect(isAlterTableCmd(cmd)).toBe(true);
      if (isAlterTableCmd(cmd)) {
        expect(cmd.AlterTableCmd.subtype).toBe('AT_AddColumn');
      }
    }
  });
});

describe('isIndexStmt', () => {
  it('narrows CREATE INDEX and exposes concurrent when set', async () => {
    const plain = await firstStmtNode('CREATE INDEX idx1 ON t(a);');
    expect(isIndexStmt(plain)).toBe(true);
    if (isIndexStmt(plain)) {
      expect(plain.IndexStmt.idxname).toBe('idx1');
      expect(plain.IndexStmt.concurrent).toBeUndefined();
    }

    const concurrent = await firstStmtNode('CREATE INDEX CONCURRENTLY idx2 ON t(a);');
    if (isIndexStmt(concurrent)) {
      expect(concurrent.IndexStmt.concurrent).toBe(true);
    }
  });
});

describe('isRenameStmt', () => {
  it('narrows ALTER TABLE ... RENAME TO', async () => {
    const node = await firstStmtNode('ALTER TABLE foo RENAME TO bar;');
    expect(isRenameStmt(node)).toBe(true);
    if (isRenameStmt(node)) {
      expect(node.RenameStmt.newname).toBe('bar');
    }
  });

  it('narrows ALTER TABLE ... RENAME COLUMN', async () => {
    const node = await firstStmtNode('ALTER TABLE foo RENAME COLUMN a TO b;');
    expect(isRenameStmt(node)).toBe(true);
    if (isRenameStmt(node)) {
      expect(node.RenameStmt.subname).toBe('a');
      expect(node.RenameStmt.newname).toBe('b');
    }
  });
});

describe('isCreateStmt', () => {
  it('narrows CREATE TABLE', async () => {
    const node = await firstStmtNode('CREATE TABLE t (id int);');
    expect(isCreateStmt(node)).toBe(true);
  });
});

describe('isTruncateStmt', () => {
  it('narrows TRUNCATE and reports CASCADE via behavior', async () => {
    const plain = await firstStmtNode('TRUNCATE foo;');
    if (isTruncateStmt(plain)) {
      expect(plain.TruncateStmt.behavior).toBe('DROP_RESTRICT');
    } else {
      throw new Error('expected TruncateStmt');
    }

    const cascade = await firstStmtNode('TRUNCATE foo CASCADE;');
    if (isTruncateStmt(cascade)) {
      expect(cascade.TruncateStmt.behavior).toBe('DROP_CASCADE');
    } else {
      throw new Error('expected TruncateStmt');
    }
  });
});

describe('isInsertStmt / isUpdateStmt', () => {
  it('narrows INSERT and UPDATE', async () => {
    const insert = await firstStmtNode('INSERT INTO t (a) VALUES (1);');
    expect(isInsertStmt(insert)).toBe(true);

    const update = await firstStmtNode('UPDATE t SET a = 1;');
    expect(isUpdateStmt(update)).toBe(true);
    expect(isInsertStmt(update)).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run test/nodes.test.ts`
Expected: FAIL — `src/nodes.ts` does not exist yet (`Cannot find module '../src/nodes.js'` or similar).

- [ ] **Step 3: Write the implementation**

```typescript
// packages/pg-ast/src/nodes.ts
import type {
  Node,
  DropStmt,
  AlterTableStmt,
  AlterTableCmd,
  IndexStmt,
  RenameStmt,
  CreateStmt,
  TruncateStmt,
  InsertStmt,
  UpdateStmt,
} from 'libpg-query';

/** A `Node` narrowed to the single-key `{ [K]: V }` shape libpg_query serializes it as. */
type Tagged<K extends string, V> = { [P in K]: V };

/**
 * The sole tag key of a tagged AST node, e.g. `"DropStmt"` for `{ DropStmt: {...} }`.
 * Every `Node`-typed field libpg_query emits has exactly one key; anything else
 * indicates the parser's output shape changed underneath us.
 */
export function nodeTag(node: Node): string {
  const keys = Object.keys(node);
  const tag = keys[0];
  if (keys.length !== 1 || tag === undefined) {
    throw new Error(
      `Expected a tagged AST node with exactly one key, got: ${keys.join(', ') || '(none)'}`,
    );
  }
  return tag;
}

export function isDropStmt(node: Node | undefined): node is Tagged<'DropStmt', DropStmt> {
  return node !== undefined && 'DropStmt' in node;
}

export function isAlterTableStmt(
  node: Node | undefined,
): node is Tagged<'AlterTableStmt', AlterTableStmt> {
  return node !== undefined && 'AlterTableStmt' in node;
}

export function isAlterTableCmd(
  node: Node | undefined,
): node is Tagged<'AlterTableCmd', AlterTableCmd> {
  return node !== undefined && 'AlterTableCmd' in node;
}

export function isIndexStmt(node: Node | undefined): node is Tagged<'IndexStmt', IndexStmt> {
  return node !== undefined && 'IndexStmt' in node;
}

export function isRenameStmt(node: Node | undefined): node is Tagged<'RenameStmt', RenameStmt> {
  return node !== undefined && 'RenameStmt' in node;
}

export function isCreateStmt(node: Node | undefined): node is Tagged<'CreateStmt', CreateStmt> {
  return node !== undefined && 'CreateStmt' in node;
}

export function isTruncateStmt(
  node: Node | undefined,
): node is Tagged<'TruncateStmt', TruncateStmt> {
  return node !== undefined && 'TruncateStmt' in node;
}

export function isInsertStmt(node: Node | undefined): node is Tagged<'InsertStmt', InsertStmt> {
  return node !== undefined && 'InsertStmt' in node;
}

export function isUpdateStmt(node: Node | undefined): node is Tagged<'UpdateStmt', UpdateStmt> {
  return node !== undefined && 'UpdateStmt' in node;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run test/nodes.test.ts`
Expected: PASS — all suites green (11 tests).

- [ ] **Step 5: Typecheck and lint**

Run: `pnpm typecheck && pnpm lint`
Expected: both exit 0. If `typecheck` fails because `test/` isn't picked up, it isn't — `packages/pg-ast/tsconfig.json` already includes `"test"` in `include`; if you see a different error, fix the actual type error, don't work around it.

- [ ] **Step 6: Commit**

```bash
git add packages/pg-ast/src/nodes.ts packages/pg-ast/test/nodes.test.ts
git commit -m "feat(pg-ast): add typed AST node-tag guards"
```

---

### Task 2: Per-statement parsing with source slices and error mapping

**Files:**

- Create: `packages/pg-ast/src/parse.ts`
- Test: `packages/pg-ast/test/parse.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// packages/pg-ast/test/parse.test.ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run test/parse.test.ts`
Expected: FAIL — `src/parse.ts` does not exist yet.

- [ ] **Step 3: Write the implementation**

```typescript
// packages/pg-ast/src/parse.ts
import { parse, hasSqlDetails } from 'libpg-query';
import type { Node } from 'libpg-query';
import { ParseError } from '@terrabase-v2/core';

/** One statement out of a (possibly multi-statement) parsed SQL string. */
export interface ParsedStatement {
  /** 0-based position of this statement among its siblings. */
  index: number;
  /** Exact source text of this statement, trimmed, semicolon excluded. */
  sql: string;
  /** The statement's AST node, e.g. `{ DropStmt: {...} }`. */
  node: Node;
  /** Byte offset of this statement within the original input. */
  location: number;
  /** Byte length of this statement within the original input. */
  length: number;
}

function toParseError(err: unknown, sql: string): ParseError {
  if (err instanceof Error && hasSqlDetails(err)) {
    return new ParseError(err.sqlDetails.message, {
      cursorPosition: err.sqlDetails.cursorPosition,
      sql,
    });
  }
  const message = err instanceof Error ? err.message : 'Unknown SQL parse error';
  return new ParseError(message, { sql });
}

/**
 * Parse `sql` (which may contain multiple `;`-separated statements) into one
 * {@link ParsedStatement} per statement via libpg_query's real Postgres parser.
 * Rejects with a {@link ParseError} (never libpg_query's own error type) on
 * invalid SQL or empty input.
 */
export async function parseStatements(sql: string): Promise<ParsedStatement[]> {
  const result = await parse(sql).catch((err: unknown) => {
    throw toParseError(err, sql);
  });

  const stmts = result.stmts ?? [];
  return stmts.map((raw, index) => {
    if (raw.stmt === undefined) {
      throw new ParseError('Statement produced no AST node', { index, sql });
    }
    const location = raw.stmt_location ?? 0;
    const length = raw.stmt_len ?? sql.length - location;
    return {
      index,
      sql: sql.slice(location, location + length).trim(),
      node: raw.stmt,
      location,
      length,
    };
  });
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run test/parse.test.ts`
Expected: PASS — all 5 tests green.

- [ ] **Step 5: Typecheck and lint**

Run: `pnpm typecheck && pnpm lint`
Expected: both exit 0.

- [ ] **Step 6: Commit**

```bash
git add packages/pg-ast/src/parse.ts packages/pg-ast/test/parse.test.ts
git commit -m "feat(pg-ast): parse SQL into per-statement AST nodes with source slices"
```

---

### Task 3: Generic AST walker

**Files:**

- Create: `packages/pg-ast/src/walk.ts`
- Test: `packages/pg-ast/test/walk.test.ts`

**Why this is safe:** libpg_query only wraps `Node`-typed fields as single-key `{ Tag: payload }` objects, and every such tag is a PascalCase Postgres node-type name. Fields typed as a concrete interface (e.g. `AlterTableStmt.relation: RangeVar`) serialize as plain objects with their own (always lowercase) field names and are never mistaken for a tag, because the walker's heuristic requires _both_ "exactly one key" _and_ "key starts with an uppercase letter." A `RangeVar` like `{ relname: "foo", inh: true, relpersistence: "p", location: 12 }` has four lowercase keys, so it's walked as plain structure, not treated as a tagged node.

- [ ] **Step 1: Write the failing test**

```typescript
// packages/pg-ast/test/walk.test.ts
import { describe, it, expect } from 'vitest';
import { parse } from 'libpg-query';
import type { Node } from 'libpg-query';
import { walk, findAll } from '../src/walk.js';

async function firstStmtNode(sql: string): Promise<Node> {
  const result = await parse(sql);
  const raw = result.stmts?.[0];
  if (!raw?.stmt) throw new Error('expected a parsed statement');
  return raw.stmt;
}

describe('walk', () => {
  it('visits every tagged node depth-first, including nested ones', async () => {
    const node = await firstStmtNode('DROP TABLE foo;');
    const tags: string[] = [];
    walk(node, (tag) => tags.push(tag));
    // DropStmt -> objects[0] List -> items[0] String
    expect(tags).toEqual(['DropStmt', 'List', 'String']);
  });

  it('does not mistake plain (untagged) payload objects like RangeVar for tags', async () => {
    const node = await firstStmtNode('ALTER TABLE bar ADD COLUMN baz int;');
    const tags: string[] = [];
    walk(node, (tag) => tags.push(tag));
    // AlterTableStmt.relation is a RangeVar (4 lowercase keys) — skipped as a tag.
    // AlterTableStmt -> cmds[0] AlterTableCmd -> def ColumnDef -> typeName.names[0..1] String
    expect(tags).toEqual(['AlterTableStmt', 'AlterTableCmd', 'ColumnDef', 'String', 'String']);
  });

  it('records the path to each visited node', async () => {
    const node = await firstStmtNode('DROP TABLE foo;');
    const paths: string[] = [];
    walk(node, (tag, _payload, path) => paths.push(`${path.join('.')}:${tag}`));
    expect(paths[0]).toBe(':DropStmt');
    expect(paths).toContain('DropStmt.objects.0:List');
  });
});

describe('findAll', () => {
  it('finds every nested node of a given tag', async () => {
    const node = await firstStmtNode('ALTER TABLE bar ADD COLUMN baz int;');
    const strings = findAll(node, 'String');
    expect(strings).toEqual([{ sval: 'pg_catalog' }, { sval: 'int4' }]);
  });

  it('returns an empty array when the tag is absent', async () => {
    const node = await firstStmtNode('DROP TABLE foo;');
    expect(findAll(node, 'IndexStmt')).toEqual([]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run test/walk.test.ts`
Expected: FAIL — `src/walk.ts` does not exist yet.

- [ ] **Step 3: Write the implementation**

```typescript
// packages/pg-ast/src/walk.ts
export type PathSegment = string | number;
export type Visitor = (tag: string, payload: unknown, path: PathSegment[]) => void;

const TAG_PATTERN = /^[A-Z]/;

function isTaggedNode(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  const tag = keys[0];
  return keys.length === 1 && tag !== undefined && TAG_PATTERN.test(tag);
}

/**
 * Depth-first walk over a libpg_query AST value. Invokes `visit` for every
 * tagged node (`{ Tag: payload }`) encountered, including the root if it is
 * itself tagged, then recurses into that node's payload. Plain arrays and
 * objects (payload structure, not AST tags) are traversed transparently.
 */
export function walk(value: unknown, visit: Visitor, path: PathSegment[] = []): void {
  if (Array.isArray(value)) {
    value.forEach((item, i) => walk(item, visit, [...path, i]));
    return;
  }
  if (value === null || typeof value !== 'object') return;

  if (isTaggedNode(value)) {
    const [tag, payload] = Object.entries(value)[0] as [string, unknown];
    visit(tag, payload, path);
    walk(payload, visit, [...path, tag]);
    return;
  }

  for (const [key, val] of Object.entries(value)) {
    walk(val, visit, [...path, key]);
  }
}

/** Collect the payload of every node tagged `tag` found anywhere under `value`. */
export function findAll(value: unknown, tag: string): unknown[] {
  const found: unknown[] = [];
  walk(value, (t, payload) => {
    if (t === tag) found.push(payload);
  });
  return found;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run test/walk.test.ts`
Expected: PASS — all 5 tests green.

- [ ] **Step 5: Typecheck and lint**

Run: `pnpm typecheck && pnpm lint`
Expected: both exit 0.

- [ ] **Step 6: Commit**

```bash
git add packages/pg-ast/src/walk.ts packages/pg-ast/test/walk.test.ts
git commit -m "feat(pg-ast): add generic depth-first AST walker"
```

---

### Task 4: Public exports and integration test

**Files:**

- Create: `packages/pg-ast/src/index.ts`
- Test: `packages/pg-ast/test/index.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// packages/pg-ast/test/index.test.ts
import { describe, it, expect } from 'vitest';
import {
  parseStatements,
  isDropStmt,
  isAlterTableStmt,
  isAlterTableCmd,
  isCreateStmt,
  walk,
  findAll,
  nodeTag,
} from '../src/index.js';

describe('pg-ast public API', () => {
  it('parses a multi-statement migration and lets callers narrow + walk each node', async () => {
    const sql = `
      CREATE TABLE users (id int);
      ALTER TABLE users ADD COLUMN email text;
      DROP TABLE IF EXISTS legacy_users CASCADE;
    `;
    const stmts = await parseStatements(sql);
    expect(stmts).toHaveLength(3);

    expect(isCreateStmt(stmts[0]?.node)).toBe(true);
    expect(nodeTag(stmts[0]!.node)).toBe('CreateStmt');

    const alter = stmts[1]?.node;
    expect(isAlterTableStmt(alter)).toBe(true);
    if (isAlterTableStmt(alter)) {
      const cmd = alter.AlterTableStmt.cmds?.[0];
      expect(isAlterTableCmd(cmd)).toBe(true);
      if (isAlterTableCmd(cmd)) {
        expect(cmd.AlterTableCmd.subtype).toBe('AT_AddColumn');
      }
    }

    expect(isDropStmt(stmts[2]?.node)).toBe(true);
    if (isDropStmt(stmts[2]?.node)) {
      expect(stmts[2]?.node.DropStmt.behavior).toBe('DROP_CASCADE');
    }

    const columnNames = findAll(alter, 'ColumnDef');
    expect(columnNames).toEqual([expect.objectContaining({ colname: 'email' })]);

    let tagCount = 0;
    walk(stmts[0]?.node, () => {
      tagCount += 1;
    });
    expect(tagCount).toBeGreaterThan(0);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run test/index.test.ts`
Expected: FAIL — `src/index.ts` does not exist yet.

- [ ] **Step 3: Write the implementation**

```typescript
// packages/pg-ast/src/index.ts
export type {
  Node,
  DropStmt,
  AlterTableStmt,
  AlterTableCmd,
  IndexStmt,
  RenameStmt,
  CreateStmt,
  TruncateStmt,
  InsertStmt,
  UpdateStmt,
} from 'libpg-query';

export {
  nodeTag,
  isDropStmt,
  isAlterTableStmt,
  isAlterTableCmd,
  isIndexStmt,
  isRenameStmt,
  isCreateStmt,
  isTruncateStmt,
  isInsertStmt,
  isUpdateStmt,
} from './nodes.js';

export { parseStatements, type ParsedStatement } from './parse.js';

export { walk, findAll, type Visitor, type PathSegment } from './walk.js';
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run test/index.test.ts`
Expected: PASS.

- [ ] **Step 5: Run the full package test suite, typecheck, lint, and build**

Run: `pnpm test && pnpm typecheck && pnpm lint && pnpm build`
Expected: all four succeed. `pnpm build` (tsup) should emit `dist/index.js` and `dist/index.d.ts` with no errors.

- [ ] **Step 6: Commit**

```bash
git add packages/pg-ast/src/index.ts packages/pg-ast/test/index.test.ts
git commit -m "feat(pg-ast): wire up public exports"
```

---

## Self-review notes (for whoever executes this plan)

- Every AST shape in this plan (tag names, field names, enum values like `DROP_CASCADE`/`AT_AddColumn`/`OBJECT_TABLE`) was captured by actually running `libpg-query@17.7.3`'s `parse()` in this repo, not inferred from `@pgsql/types`' `.d.ts` alone. If a test fails because the actual shape differs, trust the test failure over this plan — but first double check you're running the same installed version (`packages/pg-ast/package.json` pins `libpg-query: ^17.7.3`).
- This plan intentionally does not add `@pgsql/traverse` as a dependency — `walk.ts` is a small, bespoke, fully-tested alternative, per the design spec's "lightweight walker" framing and the "must build yourself" judgment call already made in `build.md`.
- Scope boundary: this plan covers `packages/pg-ast` only. It does not touch `packages/pg-safety` (the next package, which will consume these guards and the walker) — that is a separate plan.
