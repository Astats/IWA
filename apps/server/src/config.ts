import { z } from 'zod';

/**
 * Server configuration from environment variables (server design §3.1), validated at startup:
 * any invalid value stops the process (fail fast). Steps 5.2 and 5.3 add the database and OIDC
 * variables.
 */

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

const isLoopback = (hostname: string) =>
  hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';

/** An origin (`scheme://host[:port]`, nothing else), HTTPS except on loopback for development. */
const originSchema = z.string().transform((value, ctx) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    ctx.addIssue({
      code: 'custom',
      message: 'must be an origin such as https://budget.example.com',
    });
    return z.NEVER;
  }
  if (url.origin !== value.replace(/\/$/, '')) {
    ctx.addIssue({
      code: 'custom',
      message: 'must be an origin only (no path, query or fragment)',
    });
    return z.NEVER;
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url.hostname))) {
    ctx.addIssue({
      code: 'custom',
      message: 'must use https (http is allowed for localhost only)',
    });
    return z.NEVER;
  }
  return url.origin;
});

const listSchema = <T extends z.ZodType<string, string>>(item: T) =>
  z
    .string()
    .default('')
    .transform((value) =>
      value
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part !== ''),
    )
    .pipe(z.array(item));

/**
 * Postgres connection for `budget_app` (the `migrate` command gets the owner's): either
 * `DATABASE_URL`, or the standard libpq variables (`PGHOST`, `PGPORT`, `PGUSER`, `PGDATABASE`,
 * read by the driver itself) with the password from a Docker secret in `PGPASSWORD_FILE`.
 */
const databaseShape = {
  DATABASE_URL: z
    .string()
    .regex(/^postgres(ql)?:\/\/\S+$/, 'must be a postgres:// connection URL')
    .optional(),
  PGHOST: z.string().min(1).optional(),
  PGPASSWORD_FILE: z.string().min(1).optional(),
};

/**
 * DATABASE_URL or PGHOST must be set. `when` runs the check even if other variables are invalid,
 * so every problem is reported at once; it reads the raw input, which may be partly invalid.
 */
const hasDatabase = (e: unknown) => {
  const env = e as { DATABASE_URL?: unknown; PGHOST?: unknown };
  return env.DATABASE_URL !== undefined || env.PGHOST !== undefined;
};
const requireDatabase = () => ({
  path: ['DATABASE_URL'],
  message: 'is required (or PGHOST)',
  when: () => true,
});

const databaseSchema = z.object(databaseShape).refine(hasDatabase, requireDatabase());

const envSchema = z
  .object({
    PUBLIC_ORIGIN: originSchema,
    HOST: z.string().min(1).default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    /** No cross-origin access by default (design §5.1). */
    CORS_ORIGINS: listSchema(originSchema),
    /**
     * Proxy addresses or CIDR ranges whose `X-Forwarded-For` is trusted (Caddy in docker-compose),
     * so `req.ip` is the client's address. Empty: no proxy is trusted.
     */
    TRUST_PROXY: listSchema(
      z.string().regex(/^[0-9a-fA-F.:/]+$/, 'must be IP addresses or CIDR ranges'),
    ),
    LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
    ...databaseShape,
  })
  .refine(hasDatabase, requireDatabase());

export interface DatabaseConfig {
  /** Contains the password when it is part of the URL: never log it. */
  readonly url?: string;
  /** File holding the password (Docker secret), read at startup. */
  readonly passwordFile?: string;
}

export interface ServerConfig {
  readonly publicOrigin: string;
  readonly host: string;
  readonly port: number;
  readonly corsOrigins: readonly string[];
  readonly trustProxy: readonly string[];
  readonly logLevel: (typeof LOG_LEVELS)[number];
  readonly database: DatabaseConfig;
}

/** Thrown for an invalid environment. The message names variables, never their values. */
export class ConfigError extends Error {
  override readonly name = 'ConfigError';

  constructor(readonly problems: readonly string[]) {
    super(`Invalid server configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  }
}

type Env = Readonly<Record<string, string | undefined>>;

function parseEnv<S extends z.ZodType>(schema: S, keys: readonly string[], env: Env): z.output<S> {
  // Empty strings count as unset, so `FOO=` in an .env file falls back to the default.
  const present = Object.fromEntries(
    keys.map((key) => [key, env[key] === '' ? undefined : env[key]]),
  );
  const result = schema.safeParse(present);
  if (!result.success) {
    throw new ConfigError(
      result.error.issues.map((issue) => {
        const name = issue.path.length > 0 ? String(issue.path[0]) : 'environment';
        const message =
          present[name] === undefined && issue.code !== 'custom' ? 'is required' : issue.message;
        return `${name} ${message}`;
      }),
    );
  }
  return result.data;
}

function toDatabaseConfig(e: {
  DATABASE_URL?: string | undefined;
  PGPASSWORD_FILE?: string | undefined;
}) {
  return {
    ...(e.DATABASE_URL === undefined ? {} : { url: e.DATABASE_URL }),
    ...(e.PGPASSWORD_FILE === undefined ? {} : { passwordFile: e.PGPASSWORD_FILE }),
  };
}

/** The database settings alone, for the `migrate` command. */
export function loadDatabaseConfig(env: Env): DatabaseConfig {
  return toDatabaseConfig(parseEnv(databaseSchema, Object.keys(databaseShape), env));
}

export function loadConfig(env: Env): ServerConfig {
  const keys = [
    'PUBLIC_ORIGIN',
    'HOST',
    'PORT',
    'CORS_ORIGINS',
    'TRUST_PROXY',
    'LOG_LEVEL',
    ...Object.keys(databaseShape),
  ];
  const e = parseEnv(envSchema, keys, env);
  return {
    publicOrigin: e.PUBLIC_ORIGIN,
    host: e.HOST,
    port: e.PORT,
    corsOrigins: e.CORS_ORIGINS,
    trustProxy: e.TRUST_PROXY,
    logLevel: e.LOG_LEVEL,
    database: toDatabaseConfig(e),
  };
}
