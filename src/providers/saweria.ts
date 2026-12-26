import type { Request } from 'express';
import { z } from 'zod';
import { BaseProvider, type NormalizedDonation, normalizeDonation } from './base.js';
import { WebhookAuthError, WebhookValidationError } from '../utils/errors.js';

// Saweria signs these body fields joined without a separator, not the raw body.
const SIGNED_FIELDS = ['version', 'id', 'amount_raw', 'donator_name', 'donator_email'];
const TEST_ID = '00000000-0000-0000-0000-000000000000';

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
   * Verifies Saweria's HMAC-SHA256 signature header. It covers SIGNED_FIELDS only, so the message and
   * timestamp are not authenticated.
   */
  verifySignature(req: Request): void {
    const signature = req.get('saweria-callback-signature');

    const signed = SIGNED_FIELDS.map((field) => req.body?.[field] ?? '').join('');

    if (!BaseProvider.verifyHmacSha256Hex(Buffer.from(signed), this.#secret, signature)) {
      throw new WebhookAuthError('Invalid Saweria webhook signature');
    }
  }

  override isTest(body: unknown): boolean {
    return (body as { id?: unknown } | null)?.id === TEST_ID;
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

    return normalizeDonation(this.name, {
      transactionId: data.id,
      donorName: data.donator_name,
      amount: data.amount_raw,
      currency: 'IDR',
      message: data.message,
      createdAt: data.created_at,
      now,
    });
  }
}
