import { readdir, readFile } from 'node:fs/promises';
import { join, basename, relative, dirname } from 'node:path';
import { homedir } from 'node:os';
import net from 'node:net';
import yaml from 'js-yaml';
import { Pool } from 'pg';
import type { DbEntry, DiscoverResult, ProjectGroup, ServerProbe } from '../shared/api';

/**
 * Project-aware database discovery. Walks the filesystem (bounded) for `.env`
 * and `docker-compose` files, extracts Postgres connection info, probes the
 * referenced *local* servers, and merges everything into a tree grouped by the
 * project directory each config was found in.
 *
 * Only local servers are probed — a scan never reaches out to remote/production
 * hosts (those are listed as "remote", unprobed). Secrets stay in this module:
 * callers get a redacted view plus an opaque id, resolved back to params via the
 * returned index when connecting.
 */

export interface ConnParams {
  host: string;
  port: number;
  database: string;
  user: string;
  password?: string;
}

interface Found extends ConnParams {
  source: 'env' | 'compose';
  file: string; // absolute
  projectDir: string; // absolute
}

const SKIP_DIRS = new Set([
  'node_modules', '.git', '.svn', '.hg', 'dist', 'out', 'build', '.next', '.nuxt',
  '.cache', '.turbo', 'coverage', '.venv', 'venv', '__pycache__', 'vendor', 'target',
  '.cargo', '.rustup', '.npm', '.pnpm-store', 'Library', 'Applications', '.Trash',
  '.docker', '.gradle', '.m2', 'Music', 'Movies', 'Pictures',
]);

const BUDGET = { maxDepth: 6, maxDirs: 20000, timeMs: 7000 };
const TCP_TIMEOUT = 700;
const PG_TIMEOUT = 1200;

const ENV_FILE = /^\.env(\..+)?$/;
const COMPOSE_FILE = /^(docker-)?compose.*\.ya?ml$/i;

function isLocalHost(host: string): boolean {
  const h = host.toLowerCase();
  return (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '::1' ||
    h === '0.0.0.0' ||
    h === 'host.docker.internal' ||
    h.endsWith('.local') ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h)
  );
}

/** Resolve compose `${VAR:-default}` / `${VAR}` interpolation to a usable value. */
function resolveInterp(v: string): string {
  const def = /^\$\{[^}]*:-([^}]*)\}$/.exec(v);
  if (def) return def[1] as string;
  if (/^\$\{[^}]*\}$/.test(v)) return '';
  return v;
}

export function parseDsn(dsn: string): ConnParams | null {
  try {
    const u = new URL(dsn.trim());
    if (!/^postgres(ql)?:$/.test(u.protocol)) return null;
    const params: ConnParams = {
      host: u.hostname || 'localhost',
      port: u.port ? Number(u.port) : 5432,
      database: decodeURIComponent(u.pathname.replace(/^\//, '')).trim() || 'postgres',
      user: decodeURIComponent(u.username).trim() || 'postgres',
    };
    if (u.password) params.password = decodeURIComponent(u.password);
    return params;
  } catch {
    return null;
  }
}

function isPostgresDsn(v: string): boolean {
  return /^postgres(ql)?:\/\//i.test(v.trim());
}

function parseEnvVars(content: string): Map<string, string> {
  const vars = new Map<string, string>();
  for (const line of content.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    let v = m[2] ?? '';
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    vars.set(m[1] as string, v);
  }
  return vars;
}

export function fromEnv(content: string): ConnParams[] {
  const vars = parseEnvVars(content);
  const out: ConnParams[] = [];
  const seen = new Set<string>();
  const add = (p: ConnParams | null) => {
    if (!p) return;
    const k = `${p.host}:${p.port}/${p.database}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push(p);
    }
  };

  for (const [key, value] of vars) {
    if (isPostgresDsn(value) && /url|dsn|database|db|postgres|pg/i.test(key)) add(parseDsn(value));
  }

  const host = vars.get('POSTGRES_HOST') ?? vars.get('PGHOST') ?? vars.get('DB_HOST');
  const db = vars.get('POSTGRES_DB') ?? vars.get('PGDATABASE') ?? vars.get('DB_NAME');
  if (host && db) {
    const p: ConnParams = {
      host: host.trim(),
      port: Number(vars.get('POSTGRES_PORT') ?? vars.get('PGPORT') ?? vars.get('DB_PORT') ?? 5432),
      database: db.trim(),
      user: (vars.get('POSTGRES_USER') ?? vars.get('PGUSER') ?? vars.get('DB_USER') ?? 'postgres').trim(),
    };
    const pw = vars.get('POSTGRES_PASSWORD') ?? vars.get('PGPASSWORD') ?? vars.get('DB_PASSWORD');
    if (pw) p.password = pw;
    add(p);
  }
  return out;
}

function normalizeComposeEnv(env: unknown): Map<string, string> {
  const map = new Map<string, string>();
  if (Array.isArray(env)) {
    for (const item of env) {
      const s = String(item);
      const eq = s.indexOf('=');
      if (eq > 0) map.set(s.slice(0, eq), s.slice(eq + 1));
    }
  } else if (env && typeof env === 'object') {
    for (const [k, v] of Object.entries(env as Record<string, unknown>)) {
      map.set(k, v == null ? '' : String(v));
    }
  }
  return map;
}

export function fromCompose(content: string): ConnParams[] {
  let doc: unknown;
  try {
    doc = yaml.load(content);
  } catch {
    return [];
  }
  const services = (doc as { services?: Record<string, unknown> })?.services;
  if (!services || typeof services !== 'object') return [];

  const out: ConnParams[] = [];
  for (const [name, raw] of Object.entries(services)) {
    const svc = raw as { image?: unknown; environment?: unknown; ports?: unknown };
    const image = String(svc.image ?? '');
    if (!/postgres|postgis|timescale/i.test(image) && !/postgres|pg\b/i.test(name)) continue;

    const env = normalizeComposeEnv(svc.environment);
    const user = resolveInterp(env.get('POSTGRES_USER') ?? 'postgres').trim() || 'postgres';
    const database = resolveInterp(env.get('POSTGRES_DB') ?? user).trim() || user;
    const p: ConnParams = { host: 'localhost', port: 5432, database, user };
    const pw = env.get('POSTGRES_PASSWORD');
    if (pw) {
      const resolved = resolveInterp(pw);
      if (resolved) p.password = resolved;
    }

    const ports = Array.isArray(svc.ports) ? svc.ports : [];
    for (const entry of ports) {
      const s =
        entry && typeof entry === 'object'
          ? `${(entry as { published?: unknown }).published}:${(entry as { target?: unknown }).target}`
          : String(entry);
      const m = /(\d+):(\d+)/.exec(s);
      if (m) {
        p.port = Number(m[1]);
        if (m[2] === '5432') break;
      }
    }
    out.push(p);
  }
  return out;
}

async function walk(
  root: string,
  onConfig: (file: string, kind: 'env' | 'compose') => Promise<void>,
): Promise<DiscoverResult['scanned']> {
  const start = Date.now();
  let dirs = 0;
  let files = 0;
  let truncated = false;
  const stack: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }];

  while (stack.length) {
    if (Date.now() - start > BUDGET.timeMs || dirs > BUDGET.maxDirs) {
      truncated = true;
      break;
    }
    const { dir, depth } = stack.pop() as { dir: string; depth: number };
    dirs++;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const name = e.name;
      if (e.isDirectory()) {
        if (depth >= BUDGET.maxDepth || SKIP_DIRS.has(name) || name.startsWith('.')) continue;
        stack.push({ dir: join(dir, name), depth: depth + 1 });
      } else if (e.isFile()) {
        if (ENV_FILE.test(name)) {
          files++;
          await onConfig(join(dir, name), 'env');
        } else if (COMPOSE_FILE.test(name)) {
          files++;
          await onConfig(join(dir, name), 'compose');
        }
      }
    }
  }
  return { dirs, files, elapsedMs: Date.now() - start, truncated };
}

function tcpOpen(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    const finish = (ok: boolean) => {
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(TCP_TIMEOUT);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
  });
}

/** True for pg errors that mean "wrong credentials / db", so we should try another. */
function isAuthLikeError(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  return code === '28P01' || code === '28000' || code === '3D000';
}

async function probeLocalServer(
  host: string,
  port: number,
  creds: ConnParams[],
  databases: string[],
): Promise<{ reachable: boolean; version: string | null; databases: string[] }> {
  const offline = { reachable: false, version: null, databases: [] as string[] };
  if (!(await tcpOpen(host, port))) return offline;

  const attempts: { user: string; password?: string }[] = [
    ...creds.map((c) =>
      c.password !== undefined ? { user: c.user, password: c.password } : { user: c.user },
    ),
    { user: process.env['USER'] ?? 'postgres' },
    { user: 'postgres' },
    { user: 'postgres', password: 'postgres' },
  ];
  const candidateDbs = [...new Set([...databases, 'postgres', process.env['USER'] ?? 'postgres'])];

  for (const a of attempts) {
    for (const db of candidateDbs) {
      const pool = new Pool({
        host,
        port,
        user: a.user,
        ...(a.password !== undefined ? { password: a.password } : {}),
        database: db,
        connectionTimeoutMillis: PG_TIMEOUT,
        max: 1,
      });
      try {
        const v = await pool.query<{ version: string }>('SELECT version()');
        const list = await pool.query<{ datname: string }>(
          'SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname',
        );
        return {
          reachable: true,
          version: v.rows[0]?.version ?? null,
          databases: list.rows.map((r) => r.datname),
        };
      } catch (err) {
        await pool.end().catch(() => undefined);
        // A connection-level failure (timeout/refused) means the server is dead —
        // stop hammering it. Only keep trying on auth/db-not-found errors.
        if (!isAuthLikeError(err)) return offline;
      }
    }
  }
  return offline;
}

function projectMeta(projectDir: string, home: string): { name: string; path: string } {
  const rel = relative(home, projectDir);
  return { name: basename(projectDir) || projectDir, path: rel === '' ? '~' : rel };
}

export async function discover(
  root?: string,
): Promise<{ result: DiscoverResult; index: Map<string, ConnParams> }> {
  const home = homedir();
  const scanRoot = root ?? home;
  const found: Found[] = [];

  const scanned = await walk(scanRoot, async (file, kind) => {
    let content: string;
    try {
      content = await readFile(file, 'utf8');
    } catch {
      return;
    }
    const conns = kind === 'env' ? fromEnv(content) : fromCompose(content);
    for (const c of conns) found.push({ ...c, source: kind, file, projectDir: dirname(file) });
  });

  const serverKey = (h: string, p: number) => `${h}:${p}`;
  const servers = new Map<string, ConnParams[]>();
  servers.set(serverKey('localhost', 5432), []);
  for (const f of found) {
    const k = serverKey(f.host, f.port);
    servers.set(k, [...(servers.get(k) ?? []), f]);
  }

  const probes = new Map<string, { reachable: boolean; version: string | null; databases: string[] }>();
  await Promise.all(
    [...servers.entries()].map(async ([k, creds]) => {
      const [host, portStr] = k.split(':');
      const h = host as string;
      const port = Number(portStr);
      if (!isLocalHost(h)) {
        probes.set(k, { reachable: false, version: null, databases: [] }); // remote: not probed
        return;
      }
      probes.set(k, await probeLocalServer(h, port, creds, creds.map((c) => c.database)));
    }),
  );

  const index = new Map<string, ConnParams>();
  const entryKey = (h: string, p: number, db: string) => `${h}:${p}/${db}`;
  const byProject = new Map<string, { meta: { name: string; path: string }; dbs: Map<string, DbEntry> }>();

  const ensure = (dir: string, meta: { name: string; path: string }) => {
    let g = byProject.get(dir);
    if (!g) {
      g = { meta, dbs: new Map() };
      byProject.set(dir, g);
    }
    return g.dbs;
  };

  for (const f of found) {
    const id = entryKey(f.host, f.port, f.database);
    const probe = probes.get(serverKey(f.host, f.port));
    const remote = !isLocalHost(f.host);
    const live = Boolean(probe?.reachable && probe.databases.includes(f.database));
    const dbs = ensure(f.projectDir, projectMeta(f.projectDir, home));
    if (!dbs.has(id)) {
      dbs.set(id, {
        id,
        label: f.database,
        host: f.host,
        port: f.port,
        database: f.database,
        user: f.user,
        source: f.source,
        file: relative(home, f.file),
        live,
        remote,
      });
      index.set(id, stripToParams(f));
    }
  }

  // Server-enumerated databases not referenced by any config → "Live servers".
  for (const [k, probe] of probes) {
    if (!probe.reachable) continue;
    const [host, portStr] = k.split(':');
    const h = host as string;
    const port = Number(portStr);
    const creds = servers.get(k) ?? [];
    for (const db of probe.databases) {
      if (db === 'postgres' && creds.length > 0) continue;
      const id = entryKey(h, port, db);
      if (index.has(id)) continue;
      const dbs = ensure(` live@${k}`, { name: 'Live servers', path: `${h}:${port}` });
      const cred = creds[0];
      const params: ConnParams = {
        host: h,
        port,
        database: db,
        user: cred?.user ?? process.env['USER'] ?? 'postgres',
      };
      if (cred?.password !== undefined) params.password = cred.password;
      dbs.set(id, {
        id,
        label: db,
        host: h,
        port,
        database: db,
        user: params.user,
        source: 'server',
        file: null,
        live: true,
        remote: false,
      });
      index.set(id, params);
    }
  }

  const projects: ProjectGroup[] = [...byProject.values()]
    .map((g) => ({
      name: g.meta.name,
      path: g.meta.path,
      databases: [...g.dbs.values()].sort((a, b) => a.label.localeCompare(b.label)),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));

  const serverProbes: ServerProbe[] = [...probes.entries()].map(([k, p]) => {
    const [host, portStr] = k.split(':');
    return {
      host: host as string,
      port: Number(portStr),
      reachable: p.reachable,
      version: p.version,
      databaseCount: p.databases.length,
    };
  });

  return { result: { projects, servers: serverProbes, scanned }, index };
}

function stripToParams(f: Found): ConnParams {
  const p: ConnParams = { host: f.host, port: f.port, database: f.database, user: f.user };
  if (f.password !== undefined) p.password = f.password;
  return p;
}
