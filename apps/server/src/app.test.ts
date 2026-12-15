import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  buildApp,
  DEFAULT_BODY_LIMIT,
  DEFAULT_RATE_LIMIT_PER_MINUTE,
  type ReadinessCheck,
} from './app';
import type { ServerConfig } from './config';
import { PROBLEM_CONTENT_TYPE } from './problem';

const CONFIG: ServerConfig = {
  publicOrigin: 'https://budget.example.com',
  host: '127.0.0.1',
  port: 3000,
  corsOrigins: [],
  trustProxy: [],
  logLevel: 'info',
  database: {},
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Builds the app with a captured log and the extra routes the tests need. */
async function setup(
  overrides: Partial<ServerConfig> = {},
  readinessChecks: readonly ReadinessCheck[] = [],
) {
  const lines: string[] = [];
  const logStream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(chunk.toString('utf8'));
      callback();
    },
  });
  const app = await buildApp({ config: { ...CONFIG, ...overrides }, readinessChecks, logStream });

  // Test routes record what they parsed instead of echoing it, so no request data is reflected in
  // a response.
  const received: unknown[] = [];
  app.post(
    '/test/parse',
    {
      schema: {
        body: z.object({ name: z.string().max(100), amount_minor: z.number().int().optional() }),
      },
    },
    (request) => {
      received.push(request.body);
      return { ok: true };
    },
  );
  app.get('/test/boom', () => {
    throw new Error('relation "transactions" does not exist at /srv/app/db.ts:42');
  });
  app.get('/test/ip', (request) => {
    received.push({ ip: request.ip });
    return { ok: true };
  });
  app.post('/test/log', (request) => {
    request.log.info({ headers: request.headers }, 'headers');
    request.log.info({ body: request.body }, 'body');
    request.log.info({ row: { note: 'row-note-secret', amount_minor: 987_654 } }, 'row');
    request.log.info(
      { token: 'session-token-secret', code: 'one-time-code-secret' },
      'credentials',
    );
    return { ok: true };
  });

  await app.ready();
  return { app, log: () => lines.join(''), received };
}

function expectProblem(
  res: { statusCode: number; headers: Record<string, unknown>; json: () => unknown },
  status: number,
  code: string,
) {
  expect(res.statusCode).toBe(status);
  expect(res.headers['content-type']).toBe(PROBLEM_CONTENT_TYPE);
  const body = res.json() as Record<string, unknown>;
  expect(Object.keys(body).sort()).toEqual(['code', 'requestId', 'status', 'title', 'type']);
  expect(body).toMatchObject({
    status,
    code,
    type: `urn:budget:problem:${code.toLowerCase().replaceAll('_', '-')}`,
  });
  expect(body.requestId).toMatch(UUID);
  return body;
}

describe('health endpoints', () => {
  it('GET /healthz answers ok', async () => {
    const { app } = await setup();
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('GET /readyz is ready when every check passes', async () => {
    let calls = 0;
    const check: ReadinessCheck = () => {
      calls++;
      return Promise.resolve();
    };
    const { app } = await setup({}, [check, check]);
    const res = await app.inject({ method: 'GET', url: '/readyz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ready' });
    expect(calls).toBe(2);
  });

  it('GET /readyz is 503 without leaking why a check failed', async () => {
    const { app, log } = await setup({}, [
      () => Promise.reject(new Error('password authentication failed for user "budget_app"')),
    ]);
    const res = await app.inject({ method: 'GET', url: '/readyz' });
    expectProblem(res, 503, 'NOT_READY');
    expect(res.body).not.toContain('password');
    expect(log()).toContain('readiness check failed');
  });
});

describe('security headers (SEC-S08)', () => {
  it('sets the header set on every response, errors included', async () => {
    const { app } = await setup();
    for (const url of ['/healthz', '/does-not-exist', '/test/boom']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.headers).toMatchObject({
        'strict-transport-security': 'max-age=63072000; includeSubDomains',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
        'cross-origin-opener-policy': 'same-origin-allow-popups',
        'cross-origin-resource-policy': 'same-origin',
        'x-frame-options': 'DENY',
        'cache-control': 'no-store',
      });
      // The CSP comes from Caddy (design §9); the app must not send a second, different one.
      expect(res.headers['content-security-policy']).toBeUndefined();
      expect(res.headers['x-powered-by']).toBeUndefined();
    }
  });
});

describe('errors (SEC-S07)', () => {
  it('answers unknown routes with a 404 problem', async () => {
    const { app } = await setup();
    expectProblem(await app.inject({ method: 'GET', url: '/api/v1/nothing' }), 404, 'NOT_FOUND');
  });

  it('hides internal errors behind a generic 500 and logs them with the request id', async () => {
    const { app, log } = await setup();
    const res = await app.inject({ method: 'GET', url: '/test/boom' });
    const body = expectProblem(res, 500, 'INTERNAL');
    expect(body.title).toBe('Something went wrong.');
    expect(res.body).not.toMatch(/relation|transactions|\/srv|stack|db\.ts/);
    expect(log()).toContain(String(body.requestId));
    expect(log()).toContain('request failed');
  });

  it('generates its own request id and ignores a client-supplied one', async () => {
    const { app } = await setup();
    const res = await app.inject({
      method: 'GET',
      url: '/nothing',
      headers: { 'x-request-id': 'attacker-chosen' },
    });
    expect(res.json<{ requestId: string }>().requestId).not.toBe('attacker-chosen');
  });
});

describe('input validation (SEC-S05)', () => {
  const post = (
    app: Awaited<ReturnType<typeof setup>>['app'],
    payload: string,
    contentType = 'application/json',
  ) =>
    app.inject({
      method: 'POST',
      url: '/test/parse',
      payload,
      headers: { 'content-type': contentType },
    });

  it('strips unknown fields such as user_id and server_version (mass assignment)', async () => {
    const { app, received } = await setup();
    const res = await post(
      app,
      JSON.stringify({
        name: 'a',
        user_id: '00000000-0000-4000-8000-000000000000',
        server_version: 9,
      }),
    );
    expect(res.statusCode).toBe(200);
    expect(received).toEqual([{ name: 'a' }]);
  });

  it('stores SQL meta characters literally', async () => {
    const { app, received } = await setup();
    const name = `'; DROP TABLE transactions; -- "%_\\`;
    const res = await post(app, JSON.stringify({ name }));
    expect(res.statusCode).toBe(200);
    expect(received).toEqual([{ name }]);
  });

  it('rejects a body that fails the schema with VALIDATION', async () => {
    const { app } = await setup();
    const res = await post(app, JSON.stringify({ name: 42 }));
    expectProblem(res, 400, 'VALIDATION');
    expect(res.body).not.toContain('expected');
  });

  it('rejects malformed JSON with BAD_REQUEST', async () => {
    const { app } = await setup();
    expectProblem(await post(app, '{"name":'), 400, 'BAD_REQUEST');
  });

  it.each(['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x'])(
    'rejects %s with 415',
    async (contentType) => {
      const { app } = await setup();
      expectProblem(await post(app, 'name=a', contentType), 415, 'UNSUPPORTED_MEDIA_TYPE');
    },
  );

  it('rejects bodies over the limit with 413', async () => {
    const { app } = await setup();
    const res = await post(app, JSON.stringify({ name: 'x'.repeat(DEFAULT_BODY_LIMIT) }));
    expectProblem(res, 413, 'PAYLOAD_TOO_LARGE');
  });
});

describe('log redaction (SEC-S09)', () => {
  it('never writes credentials, financial fields or query strings to the log', async () => {
    const { app, log } = await setup();
    await app.inject({
      method: 'POST',
      url: '/test/log?code=query-code-secret&state=query-state-secret',
      headers: {
        authorization: 'Bearer bearer-secret',
        cookie: '__Host-budget-session=cookie-secret',
        'x-budget-device': 'device-secret',
        'x-csrf-token': 'csrf-secret',
        'content-type': 'application/json',
      },
      payload: JSON.stringify({
        rows: [{ id: 'r1', note: 'body-note-secret', amount_minor: 123_456 }],
        nested: { rows: [{ note: 'deep-note-secret', amountMinor: 654_321 }] },
      }),
    });
    const out = log();
    expect(out).toContain('[redacted]');
    expect(out).toContain('/test/log');
    for (const secret of [
      'query-code-secret',
      'query-state-secret',
      'bearer-secret',
      'cookie-secret',
      'device-secret',
      'csrf-secret',
      'body-note-secret',
      '123456',
      'deep-note-secret',
      '654321',
      'row-note-secret',
      '987654',
      'session-token-secret',
      'one-time-code-secret',
    ]) {
      expect(out, secret).not.toContain(secret);
    }
  });
});

describe('rate limiting (SEC-S06)', () => {
  it('answers 429 with Retry-After once the per-IP limit is used up', async () => {
    const { app } = await setup();
    for (let i = 0; i < DEFAULT_RATE_LIMIT_PER_MINUTE; i++) {
      expect((await app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
    }
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expectProblem(res, 429, 'RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    // Another client is not affected.
    const other = await app.inject({ method: 'GET', url: '/healthz', remoteAddress: '10.0.0.9' });
    expect(other.statusCode).toBe(200);
  });
});

describe('CORS (SEC-S11)', () => {
  it('sends no CORS headers when no origin is configured', async () => {
    const { app } = await setup();
    const res = await app.inject({
      method: 'GET',
      url: '/healthz',
      headers: { origin: 'https://budget.example.com' },
    });
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    const preflight = await app.inject({
      method: 'OPTIONS',
      url: '/healthz',
      headers: { origin: 'https://evil.example.com', 'access-control-request-method': 'POST' },
    });
    expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('allows only the configured origins, with credentials only for them', async () => {
    const { app } = await setup({ corsOrigins: ['https://app.example.com'] });
    const allowed = await app.inject({
      method: 'GET',
      url: '/healthz',
      headers: { origin: 'https://app.example.com' },
    });
    expect(allowed.headers['access-control-allow-origin']).toBe('https://app.example.com');
    expect(allowed.headers['access-control-allow-credentials']).toBe('true');

    const denied = await app.inject({
      method: 'GET',
      url: '/healthz',
      headers: { origin: 'https://evil.example.com' },
    });
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
    expect(denied.headers['access-control-allow-credentials']).toBeUndefined();
  });
});

describe('proxy trust', () => {
  const forwarded = { 'x-forwarded-for': '203.0.113.7' };

  it('ignores X-Forwarded-For unless the proxy is trusted', async () => {
    const { app, received } = await setup();
    await app.inject({ method: 'GET', url: '/test/ip', headers: forwarded });
    expect(received).toEqual([{ ip: '127.0.0.1' }]);
  });

  it('uses X-Forwarded-For from a trusted proxy', async () => {
    const { app, received } = await setup({ trustProxy: ['127.0.0.1'] });
    await app.inject({ method: 'GET', url: '/test/ip', headers: forwarded });
    expect(received).toEqual([{ ip: '203.0.113.7' }]);
  });
});
