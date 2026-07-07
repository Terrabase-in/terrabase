import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NoTargetError } from '@terrabase-v2/core';

export interface ResolveTargetContext {
  /** Explicit DSN (tests point this at ephemeral PG; a project may declare its own). */
  dsn?: string | undefined;
  /** The calling project's root; its declared target is resolved from here. */
  projectPath?: string | undefined;
}

export interface ResolvedTarget {
  dsn: string;
}

const DSN_RE = /^\s*(?:export\s+)?TERRABASE_DATABASE_URL\s*=\s*(.+?)\s*$/m;

function unquote(v: string): string {
  const t = v.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

/** Read the project's declared Postgres target from its own `.env` files only. */
async function readProjectTarget(projectPath: string): Promise<string | undefined> {
  for (const name of ['.env', '.env.local']) {
    let content: string;
    try {
      content = await readFile(join(projectPath, name), 'utf8');
    } catch {
      continue;
    }
    const m = DSN_RE.exec(content);
    if (m && m[1]) {
      const dsn = unquote(m[1]);
      if (dsn !== '') return dsn;
    }
  }
  return undefined;
}

/**
 * Resolve the Postgres target for a SINGLE tool invocation.
 *
 * Order: explicit `dsn` → the calling project's own declared
 * `TERRABASE_DATABASE_URL` → `NO_TARGET`. It NEVER falls back to a global/static
 * process env DSN for an arbitrary project, so a skill firing in project A can
 * never reach project B's database.
 */
export async function resolveTarget(ctx: ResolveTargetContext): Promise<ResolvedTarget> {
  if (ctx.dsn && ctx.dsn.trim() !== '') return { dsn: ctx.dsn };
  if (ctx.projectPath && ctx.projectPath.trim() !== '') {
    const dsn = await readProjectTarget(ctx.projectPath);
    if (dsn) return { dsn };
  }
  throw new NoTargetError();
}
