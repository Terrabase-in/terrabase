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
