import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { TerrabaseError } from '@terrabase-v2/core';
import { resolveTarget } from '../src/target.js';

describe('resolveTarget', () => {
  it('uses an explicit dsn when provided', async () => {
    const t = await resolveTarget({ dsn: 'postgres://u@localhost:5999/x' });
    expect(t.dsn).toBe('postgres://u@localhost:5999/x');
  });

  it("reads the calling project's declared TERRABASE_DATABASE_URL from .env", async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tb-proj-'));
    await writeFile(
      join(dir, '.env'),
      'FOO=bar\nTERRABASE_DATABASE_URL=postgres://u:p@localhost:5433/proj\n',
      'utf8',
    );
    const t = await resolveTarget({ projectPath: dir });
    expect(t.dsn).toBe('postgres://u:p@localhost:5433/proj');
  });

  it('excludes an inline # comment from an unquoted .env DSN', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tb-proj-'));
    await writeFile(
      join(dir, '.env'),
      'TERRABASE_DATABASE_URL=postgres://u:p@localhost:5433/proj # local override\n',
      'utf8',
    );
    const t = await resolveTarget({ projectPath: dir });
    expect(t.dsn).toBe('postgres://u:p@localhost:5433/proj');
  });

  it('strips surrounding quotes and a trailing comment', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tb-proj-'));
    await writeFile(
      join(dir, '.env'),
      'TERRABASE_DATABASE_URL="postgres://u:p@localhost:5433/proj" # local\n',
      'utf8',
    );
    const t = await resolveTarget({ projectPath: dir });
    expect(t.dsn).toBe('postgres://u:p@localhost:5433/proj');
  });

  it('throws NO_TARGET when the project declares nothing and no dsn is given', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tb-proj-'));
    await expect(resolveTarget({ projectPath: dir })).rejects.toMatchObject({ code: 'NO_TARGET' });
  });

  it('throws NO_TARGET (typed) when neither dsn nor projectPath is given', async () => {
    const err = await resolveTarget({}).then(() => null).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TerrabaseError);
    expect((err as TerrabaseError).code).toBe('NO_TARGET');
  });

  it('never falls back to process env for an arbitrary project', async () => {
    const prev = process.env['TERRABASE_DATABASE_URL'];
    process.env['TERRABASE_DATABASE_URL'] = 'postgres://global:secret@prod/db';
    try {
      const dir = await mkdtemp(join(tmpdir(), 'tb-proj-'));
      await expect(resolveTarget({ projectPath: dir })).rejects.toMatchObject({ code: 'NO_TARGET' });
    } finally {
      if (prev === undefined) delete process.env['TERRABASE_DATABASE_URL'];
      else process.env['TERRABASE_DATABASE_URL'] = prev;
    }
  });
});
