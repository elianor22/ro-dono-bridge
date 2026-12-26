import rateLimit from 'express-rate-limit';

interface LimiterOptions {
  windowMs: number;
  max: number;
  message: string;
  skipSuccessfulRequests?: boolean;
}

function createLimiter({
  windowMs,
  max,
  message,
  skipSuccessfulRequests = false,
}: LimiterOptions) {
  return rateLimit({
    windowMs,
    max,
    skipSuccessfulRequests,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({ error: message });
    },
  });
}

/**
 * Creates isolated rate limiters per route surface.
 */
export function createRateLimiters() {
  return {
    // Public webhook endpoint: strict limit per source IP (applied before JSON parsing)
    webhook: createLimiter({
      windowMs: 60 * 1000,
      max: 60,
      message: 'Too many webhook requests',
    }),

    // Roblox game servers polling & acking
    roblox: createLimiter({
      windowMs: 60 * 1000,
      max: 120,
      message: 'Too many Roblox polling requests',
    }),

    // Authenticated admin dashboard traffic (accommodates 10s overview polling + manual refresh)
    admin: createLimiter({
      windowMs: 60 * 1000,
      max: 60,
      message: 'Too many admin requests',
    }),

    // Strict brute-force lockout on failed admin auth attempts (counts only non-2xx responses)
    adminAuthFailure: createLimiter({
      windowMs: 15 * 60 * 1000,
      max: 10,
      skipSuccessfulRequests: true,
      message: 'Too many failed admin authentication attempts',
    }),

    // Lightweight guard for public healthcheck and SPA static fallback
    publicEndpoint: createLimiter({
      windowMs: 60 * 1000,
      max: 120,
      message: 'Too many requests',
    }),
  };
}

export type RateLimiters = ReturnType<typeof createRateLimiters>;
