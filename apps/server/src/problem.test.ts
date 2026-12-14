import { describe, expect, it } from 'vitest';
import { pathOnly, REDACT_PATHS } from './logger';
import { PROBLEM_CODES, problem, problemCodeFor } from './problem';

describe('problemCodeFor', () => {
  it.each([
    [{ code: 'FST_ERR_CTP_BODY_TOO_LARGE', statusCode: 413 }, 'PAYLOAD_TOO_LARGE'],
    [{ code: 'FST_ERR_CTP_INVALID_MEDIA_TYPE', statusCode: 415 }, 'UNSUPPORTED_MEDIA_TYPE'],
    [{ code: 'FST_ERR_CTP_EMPTY_JSON_BODY', statusCode: 400 }, 'BAD_REQUEST'],
    [{ code: 'FST_ERR_VALIDATION', statusCode: 400 }, 'VALIDATION'],
    [{ validation: [], statusCode: 400 }, 'VALIDATION'],
    [{ statusCode: 401 }, 'UNAUTHORIZED'],
    [{ statusCode: 403 }, 'FORBIDDEN'],
    [{ statusCode: 405 }, 'METHOD_NOT_ALLOWED'],
    [{ statusCode: 429 }, 'RATE_LIMITED'],
    [{ statusCode: 418 }, 'BAD_REQUEST'],
    [{ code: 'SOME_OTHER_CODE', statusCode: 404 }, 'NOT_FOUND'],
    [{ statusCode: 503 }, 'NOT_READY'],
    [{ statusCode: 500 }, 'INTERNAL'],
    [{ statusCode: 502 }, 'INTERNAL'],
    [new Error('boom'), 'INTERNAL'],
    ['a string', 'INTERNAL'],
    [null, 'INTERNAL'],
  ])('maps %o to %s', (error, code) => {
    expect(problemCodeFor(error)).toBe(code);
  });
});

describe('problem', () => {
  it('builds an RFC 9457 body whose status matches the code', () => {
    for (const code of Object.keys(PROBLEM_CODES) as (keyof typeof PROBLEM_CODES)[]) {
      const body = problem(code, 'req-1');
      expect(body.status).toBe(PROBLEM_CODES[code].status);
      expect(body.type).toMatch(/^urn:budget:problem:[a-z-]+$/);
    }
  });
});

describe('logger helpers', () => {
  it.each([
    ['/api/v1/auth/callback?code=abc&state=xyz', '/api/v1/auth/callback'],
    ['/healthz', '/healthz'],
    ['/?', '/'],
  ])('pathOnly(%s) drops the query', (url, path) => {
    expect(pathOnly(url)).toBe(path);
  });

  it('redacts the credential headers wherever headers are logged', () => {
    for (const header of ['authorization', 'cookie', 'x-budget-device', 'x-csrf-token']) {
      expect(REDACT_PATHS).toContain(`headers["${header}"]`);
      expect(REDACT_PATHS).toContain(`*.headers["${header}"]`);
    }
  });
});
