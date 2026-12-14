import type { FastifyServerOptions } from 'fastify';
import type { ServerConfig } from './config';

/**
 * Pino redaction (BUILD_PLAN 5.1, SEC-S09): credentials and financial fields never reach the logs,
 * whatever object they are logged in. A wildcard covers one level (an object key or an array
 * index), so the fields are listed up to four levels deep
 * (`{ body: { nested: { rows: [{ note }] } } }`).
 */
const SECRET_HEADERS = ['authorization', 'cookie', 'set-cookie', 'x-budget-device', 'x-csrf-token'];
const SECRET_FIELDS = [
  'note',
  'amount_minor',
  'amountMinor',
  'token',
  'code',
  'code_verifier',
  'password',
];

export const REDACT_PATHS: readonly string[] = [
  ...['headers', '*.headers'].flatMap((parent) =>
    SECRET_HEADERS.map((header) => `${parent}["${header}"]`),
  ),
  ...SECRET_FIELDS.flatMap((field) => [
    field,
    `*.${field}`,
    `*.*.${field}`,
    `*.*.*.${field}`,
    `*.*.*.*.${field}`,
  ]),
];

/** Logs the path without the query string: sign-in callbacks carry `code` and `state` there. */
export function pathOnly(url: string): string {
  const q = url.indexOf('?');
  return q === -1 ? url : url.slice(0, q);
}

export function loggerOptions(
  config: Pick<ServerConfig, 'logLevel'>,
  stream?: NodeJS.WritableStream,
): NonNullable<FastifyServerOptions['logger']> {
  return {
    level: config.logLevel,
    redact: { paths: [...REDACT_PATHS], censor: '[redacted]' },
    serializers: {
      req: (req: { method: string; url: string; ip: string }) => ({
        method: req.method,
        url: pathOnly(req.url),
        remoteAddress: req.ip,
      }),
    },
    ...(stream ? { stream } : {}),
  };
}
