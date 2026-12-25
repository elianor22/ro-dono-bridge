const CONTROL_AND_INVISIBLE_RE =
  /[\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFE00-\uFE0F\uFEFF\uFFA0\u{E0000}-\u{E007F}]/gu;
const HTML_TAG_RE = /<[^>]*>/g;
const ANGLE_BRACKETS_RE = /[<>]/g;
const MULTI_WHITESPACE_RE = /\s+/g;

/**
 * Normalizes and sanitizes untrusted user text for safe display in both
 * React dashboards and Roblox RichText/TextLabel UIs.
 *
 * @param {unknown} value
 * @param {{ maxLength: number, fallback?: string }} options
 * @returns {string}
 */
export function sanitizeText(value, { maxLength, fallback = '' }) {
  if (typeof value !== 'string') {
    return fallback;
  }

  const cleaned = value
    .normalize('NFC')
    .replace(CONTROL_AND_INVISIBLE_RE, ' ')
    .replace(HTML_TAG_RE, '')
    .replace(ANGLE_BRACKETS_RE, '')
    .replace(MULTI_WHITESPACE_RE, ' ')
    .trim()
    .slice(0, maxLength)
    .trim();

  return cleaned.length > 0 ? cleaned : fallback;
}

export function sanitizeDonorName(name) {
  return sanitizeText(name, { maxLength: 50, fallback: 'Anonymous' });
}

export function sanitizeMessage(message) {
  return sanitizeText(message, { maxLength: 200, fallback: '' });
}
