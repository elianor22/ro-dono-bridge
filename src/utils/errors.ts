/**
 * Application error with a safe, client-facing message and HTTP status code.
 * Internal details are never serialized to the HTTP response.
 */
export class AppError extends Error {
  readonly statusCode: number;
  readonly publicMessage: string;

  constructor(statusCode: number, publicMessage: string, internalMessage?: string) {
    super(internalMessage || publicMessage);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.publicMessage = publicMessage;
  }
}

export class WebhookAuthError extends AppError {
  constructor(publicMessage = 'Invalid webhook signature', internalMessage?: string) {
    super(401, publicMessage, internalMessage);
    this.name = 'WebhookAuthError';
  }
}

export class WebhookValidationError extends AppError {
  constructor(publicMessage = 'Invalid webhook payload', internalMessage?: string) {
    super(400, publicMessage, internalMessage);
    this.name = 'WebhookValidationError';
  }
}

export class QueueFullError extends AppError {
  constructor(publicMessage = 'Donation queue is temporarily full') {
    super(503, publicMessage);
    this.name = 'QueueFullError';
  }
}

export class DuplicateDonationError extends Error {
  constructor(id: string) {
    super(`Duplicate donation: ${id}`);
    this.name = 'DuplicateDonationError';
  }
}

/** Safe message extraction for values caught as `unknown`. */
export function errorMessage(err: unknown): unknown {
  return (err as { message?: unknown } | null | undefined)?.message || err;
}
