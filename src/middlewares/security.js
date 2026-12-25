import express from 'express';
import helmet from 'helmet';
import { AppError } from '../utils/errors.js';

/**
 * Applies HTTP hardening, proxy trust, and strict CORS.
 * JSON body parsers are intentionally mounted per-route AFTER rate limiters
 * so unauthenticated or throttled traffic never triggers JSON/rawBody allocation.
 *
 * @param {import('express').Express} app
 * @param {ReturnType<import('../config/env.js').loadEnv>} env
 */
export function applySecurityMiddlewares(app, env) {
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          fontSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
        },
      },
      crossOriginEmbedderPolicy: false,
      referrerPolicy: { policy: 'no-referrer' },
    })
  );

  const allowedOrigins = new Set(env.CORS_ORIGINS);
  const allowedApiMethods = new Set(['GET', 'POST', 'OPTIONS']);

  app.use((req, res, next) => {
    if ((req.path === '/api' || req.path.startsWith('/api/')) && !allowedApiMethods.has(req.method)) {
      res.setHeader('Allow', 'GET, POST, OPTIONS');
      return res.status(405).json({ error: 'Method not allowed' });
    }

    const origin = req.get('origin');

    if (!origin) {
      if (req.method === 'OPTIONS') {
        return res.sendStatus(204);
      }
      return next();
    }

    if (origin.length > 256 || !allowedOrigins.has(origin)) {
      return res.status(403).json({ error: 'Origin not allowed' });
    }

    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key');
    res.setHeader('Access-Control-Max-Age', '600');

    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }

    return next();
  });
}

/**
 * Scoped JSON body parser for webhook routes that preserves `req.rawBody`
 * for HMAC signature verification while capping size to 64kb.
 */
export function createWebhookJsonParser() {
  return express.json({
    limit: '64kb',
    strict: true,
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  });
}

/**
 * Scoped JSON body parser for authenticated internal API routes (no rawBody copy).
 */
export function createApiJsonParser(limit = '16kb') {
  return express.json({
    limit,
    strict: true,
  });
}

/**
 * Prevents browsers, proxies, and CDNs from caching sensitive API responses.
 */
export function noStoreCache(_req, res, next) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  return next();
}

/**
 * 404 handler for unmatched API routes.
 */
export function apiNotFoundHandler(_req, res) {
  res.status(404).json({ error: 'API endpoint not found' });
}

/**
 * Global error handler that hides stack traces, paths, and payloads from clients
 * and logs only sanitized `req.path` (never query strings).
 */
export function globalErrorHandler(err, req, res, next) {
  if (res.headersSent) {
    return next(err);
  }

  if (err instanceof AppError) {
    return res.status(err.statusCode).json({ error: err.publicMessage });
  }

  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Payload too large' });
  }

  if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
    return res.status(400).json({ error: 'Malformed JSON payload' });
  }

  const safePath = String(req.path || '').replace(/[\r\n]/g, '');
  console.error('[Unhandled Error]', {
    method: req.method,
    path: safePath,
    message: err?.message || 'Unknown error',
    stack: err?.stack,
  });

  return res.status(500).json({ error: 'Internal server error' });
}
