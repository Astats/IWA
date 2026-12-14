import { randomUUID } from 'node:crypto';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { ServerConfig } from './config';
import { loggerOptions } from './logger';
import { problemCodeFor, sendProblem } from './problem';

/** Request bodies over this size get 413 (server design §5.1; the sync push route raises it). */
export const DEFAULT_BODY_LIMIT = 64 * 1024;

/** Default rate limit per client IP (design §5.1); stricter limits are set per route. */
export const DEFAULT_RATE_LIMIT_PER_MINUTE = 120;

export const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(), payment=(), usb=()';

/** A readiness check throws when a dependency is unavailable (Postgres from Step 5.2). */
export type ReadinessCheck = () => Promise<void>;

export interface AppOptions {
  readonly config: ServerConfig;
  readonly readinessChecks?: readonly ReadinessCheck[];
  /** Log destination; tests capture it (SEC-S09). Defaults to stdout. */
  readonly logStream?: NodeJS.WritableStream;
}

export async function buildApp(options: AppOptions) {
  const { config } = options;
  const app = Fastify({
    logger: loggerOptions(config, options.logStream),
    // Never trust a client-supplied request id: generate one per request.
    genReqId: () => randomUUID(),
    requestIdHeader: false,
    trustProxy: config.trustProxy.length > 0 ? [...config.trustProxy] : false,
    bodyLimit: DEFAULT_BODY_LIMIT,
    return503OnClosing: true,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // JSON only (design §5.1): any other content type is a 415.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'string' },
    app.getDefaultJsonParser('error', 'error'),
  );

  app.setErrorHandler((error, request, reply) => {
    const code = problemCodeFor(error);
    if (code === 'INTERNAL') {
      request.log.error({ err: error }, 'request failed');
    } else {
      request.log.info({ problem: code }, 'request rejected');
    }
    return sendProblem(request, reply, code);
  });
  app.setNotFoundHandler((request, reply) => sendProblem(request, reply, 'NOT_FOUND'));

  // Security headers (BUILD_PLAN §6.2, design §9). Caddy sets the same set in production and adds
  // the CSP; here they are the fallback and what fastify.inject tests see.
  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    crossOriginResourcePolicy: { policy: 'same-origin' },
    referrerPolicy: { policy: 'no-referrer' },
    strictTransportSecurity: { maxAge: 63_072_000, includeSubDomains: true, preload: false },
    xFrameOptions: { action: 'deny' },
  });
  app.addHook('onSend', async (_request, reply) => {
    reply.header('permissions-policy', PERMISSIONS_POLICY);
    if (!reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
  });

  // CORS is off unless origins are configured (design §5.1, SEC-S11).
  if (config.corsOrigins.length > 0) {
    const allowed = new Set(config.corsOrigins);
    await app.register(cors, {
      origin: (origin, cb) => {
        cb(null, origin !== undefined && allowed.has(origin));
      },
      credentials: true,
      methods: ['GET', 'POST', 'DELETE'],
      maxAge: 600,
    });
  }

  await app.register(rateLimit, {
    global: true,
    max: DEFAULT_RATE_LIMIT_PER_MINUTE,
    timeWindow: '1 minute',
    // Thrown into the error handler, which answers with a problem (429 keeps its Retry-After).
    errorResponseBuilder: (_request, context) =>
      Object.assign(new Error('rate limited'), { statusCode: context.statusCode }),
  });

  const healthResponse = { 200: z.object({ status: z.literal('ok') }) };
  app.get('/healthz', { schema: { response: healthResponse } }, () => ({ status: 'ok' as const }));

  const readinessChecks = options.readinessChecks ?? [];
  app.get(
    '/readyz',
    { schema: { response: { 200: z.object({ status: z.literal('ready') }) } } },
    async (request, reply) => {
      try {
        await Promise.all(readinessChecks.map((check) => check()));
      } catch (err) {
        request.log.warn({ err }, 'readiness check failed');
        return sendProblem(request, reply, 'NOT_READY');
      }
      return { status: 'ready' as const };
    },
  );

  return app;
}
