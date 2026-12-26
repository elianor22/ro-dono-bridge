import type { RequestHandler } from 'express';
import { z } from 'zod';
import type { ValidatedInput } from '../types.js';
import { AppError } from '../utils/errors.js';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_JSON_DEPTH = 6;
const MAX_JSON_KEYS = 200;

/**
 * Reusable strict schema for endpoints that must not accept any query parameters.
 */
export const emptyQuerySchema = z.object({}).strict();

/**
 * Strict integer query-parameter schema that rejects HTTP Parameter Pollution arrays,
 * empty strings, hex ("0x10"), scientific notation ("1e2"), whitespace, and floats.
 */
export function strictIntQueryParam(min: number, max: number, defaultValue: number) {
  return z
    .string()
    .regex(/^\d{1,6}$/, 'Must be a plain base-10 integer')
    .transform((val) => Number.parseInt(val, 10))
    .refine((num) => num >= min && num <= max, `Must be between ${min} and ${max}`)
    .default(defaultValue);
}

function inspectJsonSafety(value: unknown, state: { keyCount: number }, depth = 0): void {
  if (depth > MAX_JSON_DEPTH) {
    throw new AppError(400, 'Request payload exceeds maximum nesting depth');
  }

  if (value === null || typeof value !== 'object') {
    return;
  }

  if (Array.isArray(value)) {
    if (value.length > MAX_JSON_KEYS) {
      throw new AppError(400, 'Request payload array exceeds maximum length');
    }
    for (const item of value) {
      inspectJsonSafety(item, state, depth + 1);
    }
    return;
  }

  const keys = Object.keys(value);
  state.keyCount += keys.length;
  if (state.keyCount > MAX_JSON_KEYS) {
    throw new AppError(400, 'Request payload exceeds maximum key count');
  }

  for (const key of keys) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new AppError(400, 'Forbidden key in request payload');
    }
    inspectJsonSafety((value as Record<string, unknown>)[key], state, depth + 1);
  }
}

/**
 * Rejects requests whose Content-Type is not strictly application/json.
 */
export const requireJsonContentType: RequestHandler = (req, _res, next) => {
  if (!req.is('application/json')) {
    return next(new AppError(415, 'Content-Type must be application/json'));
  }
  return next();
};

/**
 * Rejects prototype-pollution keys and overly nested JSON structures before schema validation.
 */
export const guardJsonPayload: RequestHandler = (req, _res, next) => {
  if (req.body === undefined) {
    return next();
  }
  if (req.body === null || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return next(new AppError(400, 'Request body must be a JSON object'));
  }

  try {
    inspectJsonSafety(req.body, { keyCount: 0 }, 0);
  } catch (err) {
    return next(err);
  }

  return next();
};

export interface RequestSchemas {
  params?: z.ZodType;
  query?: z.ZodType;
  body?: z.ZodType;
  errorMessage?: string;
}

/**
 * Zero-trust request validator middleware.
 * Validates params, query, and body with strict Zod schemas and attaches the
 * validated, normalized output to `req.validated` so handlers never read raw inputs.
 */
export function validateRequest({
  params,
  query,
  body,
  errorMessage = 'Invalid request input',
}: RequestSchemas): RequestHandler {
  return function validateMiddleware(req, _res, next) {
    const validated: ValidatedInput = {};

    if (params) {
      const parsed = params.safeParse(req.params);
      if (!parsed.success) {
        return next(new AppError(400, errorMessage));
      }
      validated.params = parsed.data;
    }

    if (query) {
      const parsed = query.safeParse(req.query);
      if (!parsed.success) {
        return next(new AppError(400, errorMessage));
      }
      validated.query = parsed.data;
    }

    if (body) {
      const parsed = body.safeParse(req.body);
      if (!parsed.success) {
        return next(new AppError(400, errorMessage));
      }
      validated.body = parsed.data;
    }

    req.validated = validated;
    return next();
  };
}
