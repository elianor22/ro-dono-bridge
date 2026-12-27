import type { Request, RequestHandler } from 'express';
import { createRemoteJWKSet, errors, type JWTVerifyGetKey, jwtVerify } from 'jose';
import { z } from 'zod';
import type { LookupRole } from '../services/profiles.js';
import { AppError } from '../utils/errors.js';

const MAX_AUTH_HEADER_LENGTH = 8192;

const claimsSchema = z.object({
  sub: z.uuid(),
  role: z.literal('authenticated'),
  is_anonymous: z.literal(false).optional(),
});

// Failures to obtain the signing keys, as opposed to a bad token.
const KEY_FETCH_ERROR_CODES = new Set(['ERR_JOSE_GENERIC', 'ERR_JWKS_TIMEOUT', 'ERR_JWKS_INVALID']);

function extractBearerToken(req: Request): string | null {
  const header = req.get('authorization');
  if (!header || header.length > MAX_AUTH_HEADER_LENGTH) {
    return null;
  }
  return /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(header)?.[1] ?? null;
}

async function verifyUserId(
  token: string,
  jwks: JWTVerifyGetKey,
  issuer: string
): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, jwks, {
      issuer,
      audience: 'authenticated',
      algorithms: ['ES256', 'RS256'],
      requiredClaims: ['exp'],
    });
    const claims = claimsSchema.safeParse(payload);
    return claims.success ? claims.data.sub : null;
  } catch (err) {
    if (err instanceof errors.JOSEError && !KEY_FETCH_ERROR_CODES.has(err.code)) {
      return null;
    }
    console.error('[Admin Auth] Could not load Supabase signing keys:', err);
    throw new AppError(503, 'Layanan login sedang tidak bisa dihubungi. Coba lagi sebentar');
  }
}

/**
 * Admits only Supabase Auth users whose profile role is `admin`.
 * 401 means the login is missing, invalid or expired; 403 means a valid login without access.
 */
export function createAdminAuthMiddleware({
  supabaseUrl,
  lookupRole,
}: {
  supabaseUrl: string;
  lookupRole: LookupRole;
}): RequestHandler {
  const issuer = `${supabaseUrl}/auth/v1`;
  const jwks = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));

  return async function requireAdmin(req, res, next) {
    try {
      const token = extractBearerToken(req);
      const userId = token && (await verifyUserId(token, jwks, issuer));
      if (!userId) {
        res.setHeader('WWW-Authenticate', 'Bearer');
        return next(new AppError(401, 'Unauthorized'));
      }
      if ((await lookupRole(userId)) !== 'admin') {
        return next(new AppError(403, 'Admin access required'));
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}
