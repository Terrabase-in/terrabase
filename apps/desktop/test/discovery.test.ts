import { describe, it, expect } from 'vitest';
import { parseDsn, fromEnv, fromCompose } from '../src/main/discovery';

describe('parseDsn', () => {
  it('parses a full Postgres URL', () => {
    expect(parseDsn('postgres://alice:secret@db.local:5433/shop')).toEqual({
      host: 'db.local',
      port: 5433,
      database: 'shop',
      user: 'alice',
      password: 'secret',
    });
  });

  it('defaults host/port/db/user and ignores non-postgres URLs', () => {
    expect(parseDsn('postgresql://localhost/mydb')).toMatchObject({
      host: 'localhost',
      port: 5432,
      database: 'mydb',
      user: 'postgres',
    });
    expect(parseDsn('mysql://localhost/x')).toBeNull();
    expect(parseDsn('not a url')).toBeNull();
  });
});

describe('fromEnv', () => {
  it('extracts a DATABASE_URL and strips quotes', () => {
    const out = fromEnv('# comment\nexport DATABASE_URL="postgres://u:p@localhost:5432/app"\nFOO=bar');
    expect(out).toEqual([
      { host: 'localhost', port: 5432, database: 'app', user: 'u', password: 'p' },
    ]);
  });

  it('assembles a DSN from POSTGRES_* parts', () => {
    const out = fromEnv('POSTGRES_HOST=localhost\nPOSTGRES_DB=widgets\nPOSTGRES_USER=w\nPOSTGRES_PASSWORD=pw');
    expect(out[0]).toMatchObject({ host: 'localhost', database: 'widgets', user: 'w', password: 'pw' });
  });

  it('ignores files with no postgres config', () => {
    expect(fromEnv('NODE_ENV=production\nPORT=3000')).toEqual([]);
  });
});

describe('fromCompose', () => {
  it('extracts a postgres service with a remapped published port', () => {
    const yaml = `
services:
  db:
    image: postgres:16
    environment:
      POSTGRES_USER: app
      POSTGRES_PASSWORD: sikret
      POSTGRES_DB: appdb
    ports:
      - "5544:5432"
  web:
    image: nginx
`;
    const out = fromCompose(yaml);
    expect(out).toEqual([
      { host: 'localhost', port: 5544, database: 'appdb', user: 'app', password: 'sikret' },
    ]);
  });

  it('handles array-style environment and no db service', () => {
    expect(fromCompose('services:\n  web:\n    image: nginx\n')).toEqual([]);
  });
});
