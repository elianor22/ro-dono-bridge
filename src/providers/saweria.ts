import type { Request } from 'express';
import { z } from 'zod';
import { BaseProvider, type NormalizedDonation, NormalizedDonationSchema } from './base.js';
import { sanitizeDonorName, sanitizeMessage } from '../services/sanitizer.js';
import { WebhookAuthError, WebhookValidationError } from '../utils/errors.js';

const saweriaPayloadSchema = z
  .object({
    version: z.string().max(32).optional(),
    created_at: z
      .string()
      .min(1)
      .max(64)
      .refine((val) => !Number.isNaN(Date.parse(val)), 'Invalid created_at timestamp'),
    id: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .regex(/^[^\u0000-\u001F\u007F\s]+$/, 'Invalid transaction id'),
    type: z.literal('donation').default('donation'),
    amount_raw: z.number().int().min(1).max(1_000_000_000),
    cut: z.number().finite().nonnegative().max(1_000_000_000).optional(),
    donator_name: z.string().max(120).optional().default('Anonymous'),
    // Accepted from Saweria schema so .strict() passes, but discarded before queuing (no PII stored).
    donator_email: z.string().max(254).optional(),
    donator_is_user: z.boolean().optional(),
    message: z.string().max(1000).optional().default(''),
    etc: z
      .record(z.string().max(64), z.unknown())
      .refine((obj) => Object.keys(obj).length <= 20, 'etc contains too many keys')
      .optional(),
  })
  .strict();

export interface SaweriaProviderOptions {
  maxAgeMs?: number;
  maxFutureMs?: number;
}

export class SaweriaProvider extends BaseProvider {
  readonly #secret: string;
  readonly #maxAgeMs: number;
  readonly #maxFutureMs: number;

  constructor(
    webhookSecret: string,
    { maxAgeMs = 3_600_000, maxFutureMs = 300_000 }: SaweriaProviderOptions = {}
  ) {
    super('saweria');
    this.#secret = webhookSecret;
    this.#maxAgeMs = maxAgeMs;
    this.#maxFutureMs = maxFutureMs;
  }

  /**
   * Verifies Saweria's HMAC-SHA256 signature header against the raw request body.
   */
  verifySignature(req: Request): void {
    const signature = req.get('saweria-callback-signature');

    if (!BaseProvider.verifyHmacSha256Hex(req.rawBody, this.#secret, signature)) {
      throw new WebhookAuthError('Invalid Saweria webhook signature');
    }
  }

  /**
   * Strictly validates, enforces timestamp freshness, and normalizes a Saweria webhook payload.
   */
  parseAndValidate(body: unknown, now = Date.now()): NormalizedDonation {
    const parsed = saweriaPayloadSchema.safeParse(body);
    if (!parsed.success) {
      throw new WebhookValidationError('Invalid Saweria webhook payload');
    }

    const data = parsed.data;
    const createdMs = Date.parse(data.created_at);

    if (now - createdMs > this.#maxAgeMs || createdMs - now > this.#maxFutureMs) {
      throw new WebhookValidationError('Webhook timestamp is outside the allowed freshness window');
    }

    const normalized = {
      id: `${this.name}:${data.id}`,
      provider: this.name,
      transactionId: data.id,
      donorName: sanitizeDonorName(data.donator_name),
      amount: Math.round(data.amount_raw),
      currency: 'IDR',
      message: sanitizeMessage(data.message),
      createdAt: new Date(createdMs).toISOString(),
      receivedAt: new Date(now).toISOString(),
    };

    const validated = NormalizedDonationSchema.safeParse(normalized);
    if (!validated.success) {
      throw new WebhookValidationError('Invalid normalized donation payload');
    }

    return validated.data;
  }
}
