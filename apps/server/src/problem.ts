import type { FastifyReply, FastifyRequest } from 'fastify';

/**
 * RFC 9457 problem details (server design §5.1, SEC-S07). Every error response uses this shape with
 * a generic, translatable `code`; no stack traces, SQL errors or internal messages.
 */
export const PROBLEM_CODES = {
  BAD_REQUEST: { status: 400, title: 'The request is invalid.' },
  VALIDATION: { status: 400, title: 'The request failed validation.' },
  UNAUTHORIZED: { status: 401, title: 'Authentication is required.' },
  FORBIDDEN: { status: 403, title: 'The request is not allowed.' },
  NOT_FOUND: { status: 404, title: 'The resource was not found.' },
  METHOD_NOT_ALLOWED: { status: 405, title: 'The method is not allowed.' },
  PAYLOAD_TOO_LARGE: { status: 413, title: 'The request body is too large.' },
  UNSUPPORTED_MEDIA_TYPE: { status: 415, title: 'The request body must be JSON.' },
  RATE_LIMITED: { status: 429, title: 'Too many requests. Try again later.' },
  INTERNAL: { status: 500, title: 'Something went wrong.' },
  NOT_READY: { status: 503, title: 'The service is not ready.' },
} as const;

export type ProblemCode = keyof typeof PROBLEM_CODES;

export interface Problem {
  type: string;
  title: string;
  status: number;
  code: ProblemCode;
  requestId: string;
}

export const PROBLEM_CONTENT_TYPE = 'application/problem+json; charset=utf-8';

export function problem(code: ProblemCode, requestId: string): Problem {
  const { status, title } = PROBLEM_CODES[code];
  return {
    type: `urn:budget:problem:${code.toLowerCase().replaceAll('_', '-')}`,
    title,
    status,
    code,
    requestId,
  };
}

export function sendProblem(request: FastifyRequest, reply: FastifyReply, code: ProblemCode) {
  const body = problem(code, request.id);
  return reply.code(body.status).type(PROBLEM_CONTENT_TYPE).send(body);
}

/** Fastify's own error codes that map to a specific problem. */
const FASTIFY_CODES: Readonly<Record<string, ProblemCode>> = {
  FST_ERR_CTP_BODY_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  FST_ERR_CTP_INVALID_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  FST_ERR_CTP_INVALID_CONTENT_LENGTH: 'BAD_REQUEST',
  FST_ERR_CTP_EMPTY_JSON_BODY: 'BAD_REQUEST',
  FST_ERR_CTP_INVALID_JSON_BODY: 'BAD_REQUEST',
  FST_ERR_VALIDATION: 'VALIDATION',
};

const STATUS_CODES: Readonly<Record<number, ProblemCode>> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  429: 'RATE_LIMITED',
  503: 'NOT_READY',
};

/** Maps any thrown error to a problem code. Unknown errors and 5xx are INTERNAL. */
export function problemCodeFor(error: unknown): ProblemCode {
  if (typeof error !== 'object' || error === null) return 'INTERNAL';
  const e = error as { code?: unknown; statusCode?: unknown; validation?: unknown };
  if (e.validation !== undefined) return 'VALIDATION';
  if (typeof e.code === 'string') {
    const mapped = FASTIFY_CODES[e.code];
    if (mapped) return mapped;
  }
  if (typeof e.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 500) {
    return STATUS_CODES[e.statusCode] ?? 'BAD_REQUEST';
  }
  if (e.statusCode === 503) return 'NOT_READY';
  return 'INTERNAL';
}
