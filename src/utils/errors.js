/**
 * Application error with a safe, client-facing message and HTTP status code.
 * Internal details are never serialized to the HTTP response.
 */
export class AppError extends Error {
  /**
   * @param {number} statusCode
   * @param {string} publicMessage
   * @param {string} [internalMessage]
   */
  constructor(statusCode, publicMessage, internalMessage) {
    super(internalMessage || publicMessage);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.publicMessage = publicMessage;
  }
}

export class WebhookAuthError extends AppError {
  constructor(publicMessage = 'Invalid webhook signature', internalMessage) {
    super(401, publicMessage, internalMessage);
    this.name = 'WebhookAuthError';
  }
}

export class WebhookValidationError extends AppError {
  constructor(publicMessage = 'Invalid webhook payload', internalMessage) {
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
  constructor(id) {
    super(`Duplicate donation: ${id}`);
    this.name = 'DuplicateDonationError';
  }
}
