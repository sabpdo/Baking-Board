/**
 * Extractor queue poison-pill policy. A row that keeps failing must
 * not be reclaimed forever, blocking the 10-minute processor and
 * retrying a broken source endlessly:
 *  - at most MAX_ATTEMPTS claims, ever, until a baker manually
 *    retries (manual retry resets attempts — a human decided)
 *  - between attempts, exponential backoff via next_attempt_at:
 *    10m, 20m, 40m, 80m (capped), matching the processor cadence
 *  - a stale processing row at the cap is failed, not reclaimed
 */
export const EXTRACTOR_MAX_ATTEMPTS = 5;
export const EXTRACTOR_LEASE_MINUTES = 15;

/** Minutes to wait before attempt `attempts + 1` may be claimed. */
export function extractorBackoffMinutes(attempts: number): number {
  return Math.min(120, 10 * 2 ** Math.max(0, attempts - 1));
}

export const extractorExhausted = (attempts: number): boolean =>
  attempts >= EXTRACTOR_MAX_ATTEMPTS;
