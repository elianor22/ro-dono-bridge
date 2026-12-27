import crypto from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import { z } from 'zod';
import { hashKey } from '../services/settings.js';
import { AppError } from '../utils/errors.js';

const tokenSchema = z
  .string()
  .min(32)
  .max(512)
  .regex(/^[\x21-\x7E]+$/);

function extractAndValidateToken(req: Request): string | null {
  const authHeader = req.get('authorization');
  const apiKeyHeader = req.get('x-api-key');

  let bearerToken: string | null = null;
  if (authHeader !== undefined) {
    if (authHeader.length > 530) {
      return null;
    }
    const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
    if (!match) {
      return null;
    }
    bearerToken = match[1] ?? null;
  }

  let headerToken: string | null = null;
  if (apiKeyHeader !== undefined) {
    if (apiKeyHeader.length > 512) {
      return null;
    }
    headerToken = apiKeyHeader.trim();
  }

  if (bearerToken && headerToken && bearerToken !== headerToken) {
    return null;
  }

  const candidate = bearerToken || headerToken;
  if (!candidate) {
    return null;
  }

  const parsed = tokenSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

/**
 * Builds a fail-closed authentication middleware for the key whose SHA-256 (hex) `getKeyHash`
 * returns. Nobody gets in while there is no key. Comparing digests takes constant time and does not
 * reveal the length of the key.
 */
export function createAuthMiddleware(getKeyHash: () => Promise<string | null>): RequestHandler {
  return async function requireAuth(req, res, next) {
    try {
      const token = extractAndValidateToken(req);
      const expected = token && (await getKeyHash());
      if (
        !expected ||
        !crypto.timingSafeEqual(Buffer.from(hashKey(token), 'hex'), Buffer.from(expected, 'hex'))
      ) {
        res.setHeader('WWW-Authenticate', 'Bearer');
        return next(new AppError(401, 'Unauthorized'));
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}
