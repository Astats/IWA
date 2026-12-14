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

const envSchema = z.object({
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
});

export interface ServerConfig {
  readonly publicOrigin: string;
  readonly host: string;
  readonly port: number;
  readonly corsOrigins: readonly string[];
  readonly trustProxy: readonly string[];
  readonly logLevel: (typeof LOG_LEVELS)[number];
}

/** Thrown for an invalid environment. The message names variables, never their values. */
export class ConfigError extends Error {
  override readonly name = 'ConfigError';

  constructor(readonly problems: readonly string[]) {
    super(`Invalid server configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  }
}

export function loadConfig(env: Readonly<Record<string, string | undefined>>): ServerConfig {
  // Empty strings count as unset, so `FOO=` in an .env file falls back to the default.
  const present = Object.fromEntries(
    Object.keys(envSchema.shape).map((key) => [key, env[key] === '' ? undefined : env[key]]),
  );
  const result = envSchema.safeParse(present);
  if (!result.success) {
    throw new ConfigError(
      result.error.issues.map((issue) => {
        const name = issue.path.length > 0 ? String(issue.path[0]) : 'environment';
        const message = present[name] === undefined ? 'is required' : issue.message;
        return `${name} ${message}`;
      }),
    );
  }
  const e = result.data;
  return {
    publicOrigin: e.PUBLIC_ORIGIN,
    host: e.HOST,
    port: e.PORT,
    corsOrigins: e.CORS_ORIGINS,
    trustProxy: e.TRUST_PROXY,
    logLevel: e.LOG_LEVEL,
  };
}
