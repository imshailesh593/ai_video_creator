import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Cashfree webhook signature: base64(HMAC-SHA256(timestamp + rawBody)).
 * `rawBody` must be the exact bytes received, not re-serialised JSON.
 * TODO: confirm against the client's sandbox account before go-live.
 */
export function verifyCashfreeSignature(
  rawBody: string,
  timestamp: string,
  signature: string,
  secret: string,
): boolean {
  const expected = Buffer.from(createHmac('sha256', secret).update(timestamp + rawBody).digest('base64'));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
