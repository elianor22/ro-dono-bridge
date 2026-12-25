import crypto from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../utils/errors.js';

const tokenSchema = z
  .string()
  .min(32)
  .max(512)
  .regex(/^[\x21-\x7E]+$/);

function sha256Buffer(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Compares two secrets in constant time using SHA-256 digests so differing
 * token lengths cannot throw or leak length via timing side-channels.
 *
 * @param {string} provided
 * @param {string} expected
 * @returns {boolean}
 */
export function timingSafeEqualSecret(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') {
    return false;
  }
  if (provided.length === 0 || expected.length === 0) {
    return false;
  }
  return crypto.timingSafeEqual(sha256Buffer(provided), sha256Buffer(expected));
}

function extractAndValidateToken(req) {
  const authHeader = req.get('authorization');
  const apiKeyHeader = req.get('x-api-key');

  let bearerToken = null;
  if (authHeader !== undefined) {
    if (authHeader.length > 530) {
      return null;
    }
    const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
    if (!match) {
      return null;
    }
    bearerToken = match[1];
  }

  let headerToken = null;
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
 * Builds an isolated fail-closed authentication middleware for a specific secret.
 * Validates token format and length bounds before cryptographic comparison.
 *
 * @param {string} expectedSecret
 */
export function createAuthMiddleware(expectedSecret) {
  if (typeof expectedSecret !== 'string' || expectedSecret.length < 32) {
    throw new Error('Auth middleware requires a secret of at least 32 characters');
  }

  return function requireAuth(req, res, next) {
    const token = extractAndValidateToken(req);

    if (!token || !timingSafeEqualSecret(token, expectedSecret)) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      return next(new AppError(401, 'Unauthorized'));
    }

    return next();
  };
}
