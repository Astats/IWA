import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, loadDatabaseConfig } from './config';

const DB_URL = 'postgres://budget_app:pw@postgres:5432/budget';
const BASE = { PUBLIC_ORIGIN: 'https://budget.example.com', DATABASE_URL: DB_URL };

function problemsOf(env: Record<string, string | undefined>): readonly string[] {
  try {
    loadConfig(env);
  } catch (err) {
    if (err instanceof ConfigError) return err.problems;
    throw err;
  }
  throw new Error('expected a ConfigError');
}

describe('loadConfig', () => {
  it('applies the defaults', () => {
    expect(loadConfig(BASE)).toEqual({
      publicOrigin: 'https://budget.example.com',
      host: '127.0.0.1',
      port: 3000,
      corsOrigins: [],
      trustProxy: [],
      logLevel: 'info',
      database: { url: DB_URL },
    });
  });

  it('reads every variable', () => {
    expect(
      loadConfig({
        PUBLIC_ORIGIN: 'https://budget.example.com/',
        HOST: '0.0.0.0',
        PORT: '8080',
        CORS_ORIGINS: 'https://a.example.com, https://b.example.com:8443',
        TRUST_PROXY: '172.18.0.0/16,10.0.0.2',
        LOG_LEVEL: 'warn',
        DATABASE_URL: '',
        PGHOST: 'postgres',
        PGPASSWORD_FILE: '/run/secrets/pg_app_password',
      }),
    ).toEqual({
      publicOrigin: 'https://budget.example.com',
      host: '0.0.0.0',
      port: 8080,
      corsOrigins: ['https://a.example.com', 'https://b.example.com:8443'],
      trustProxy: ['172.18.0.0/16', '10.0.0.2'],
      logLevel: 'warn',
      database: { passwordFile: '/run/secrets/pg_app_password' },
    });
  });

  it('treats empty values as unset', () => {
    expect(loadConfig({ ...BASE, PORT: '', CORS_ORIGINS: '', LOG_LEVEL: '' })).toMatchObject({
      port: 3000,
      corsOrigins: [],
      logLevel: 'info',
    });
  });

  it('requires PUBLIC_ORIGIN', () => {
    expect(problemsOf({})).toEqual([
      'PUBLIC_ORIGIN is required',
      'DATABASE_URL is required (or PGHOST)',
    ]);
  });

  it.each([
    ['http://budget.example.com', 'https'],
    ['https://budget.example.com/app', 'origin only'],
    ['https://budget.example.com?x=1', 'origin only'],
    ['budget.example.com', 'origin such as'],
  ])('rejects PUBLIC_ORIGIN %s', (value, fragment) => {
    const [message] = problemsOf({ ...BASE, PUBLIC_ORIGIN: value });
    expect(message).toMatch(/^PUBLIC_ORIGIN /);
    expect(message).toContain(fragment);
  });

  it.each(['http://localhost:5173', 'http://127.0.0.1:3000', 'http://[::1]:3000'])(
    'allows http on loopback (%s)',
    (value) => {
      expect(loadConfig({ ...BASE, PUBLIC_ORIGIN: value }).publicOrigin).toBe(value);
    },
  );

  it('lists every invalid variable at once', () => {
    const problems = problemsOf({
      ...BASE,
      PORT: '70000',
      LOG_LEVEL: 'verbose',
      CORS_ORIGINS: 'https://ok.example.com,http://evil.example.com',
      TRUST_PROXY: 'caddy',
    });
    expect(problems.map((p) => p.split(' ')[0])).toEqual([
      'PORT',
      'CORS_ORIGINS',
      'TRUST_PROXY',
      'LOG_LEVEL',
    ]);
  });

  it('never echoes values in the error message', () => {
    const secret = 'postgres://budget:s3cret-password@db/budget';
    let message = '';
    try {
      loadConfig({
        PUBLIC_ORIGIN: secret,
        PORT: secret,
        TRUST_PROXY: secret,
        LOG_LEVEL: secret,
        DATABASE_URL: 'not-a-url s3cret-password',
      });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain('PUBLIC_ORIGIN');
    expect(message).toContain('DATABASE_URL must be a postgres:// connection URL');
    expect(message).not.toContain('s3cret');
  });
});

describe('loadDatabaseConfig', () => {
  it('needs only the database variables (the migrate command)', () => {
    expect(loadDatabaseConfig({ DATABASE_URL: DB_URL })).toEqual({ url: DB_URL });
    expect(loadDatabaseConfig({ PGHOST: 'postgres' })).toEqual({});
  });

  it('requires DATABASE_URL or PGHOST', () => {
    expect(() => loadDatabaseConfig({})).toThrow(/DATABASE_URL is required \(or PGHOST\)/);
  });
});
