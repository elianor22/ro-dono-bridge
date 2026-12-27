import rateLimit from 'express-rate-limit';

interface LimiterOptions {
  windowMs: number;
  max: number;
  message: string;
  /** Counts only requests that end with 401 or 403. */
  onlyAuthFailures?: boolean;
}

function createLimiter({
  windowMs,
  max,
  message,
  onlyAuthFailures = false,
}: LimiterOptions) {
  return rateLimit({
    windowMs,
    max,
    skipSuccessfulRequests: onlyAuthFailures,
    requestWasSuccessful: (_req, res) => res.statusCode !== 401 && res.statusCode !== 403,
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

    // Authenticated admin dashboard traffic (live refreshes at most every 2s + manual refresh)
    admin: createLimiter({
      windowMs: 60 * 1000,
      max: 60,
      message: 'Terlalu banyak permintaan. Tunggu sebentar',
    }),

    // Strict brute-force lockout on failed admin auth attempts (a mistyped form does not count)
    adminAuthFailure: createLimiter({
      windowMs: 15 * 60 * 1000,
      max: 10,
      onlyAuthFailures: true,
      message: 'Terlalu banyak login gagal. Coba lagi dalam 15 menit',
    }),

    // Lightweight guard for public healthcheck and SPA static fallback
    publicEndpoint: createLimiter({
      windowMs: 60 * 1000,
      max: 120,
      message: 'Too many requests',
    }),
  };
}
