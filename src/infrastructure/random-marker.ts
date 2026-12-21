import type { MarkerSource } from '../application/ports';

/** Number of random bytes behind a request marker: 6 bytes are 12 hexadecimal characters (48 bits). */
const MARKER_BYTES = 6;

/**
 * Draws a request marker (ADR 0023, D8) from the platform's cryptographically secure generator,
 * never from `Math.random`. It is an identifier the customer can read, not a credential. A collision
 * is not trusted away: the UNIQUE index on `request_marker` rejects it and the claim redraws.
 */
export function createMarkerSource(
  fill: (bytes: Uint8Array<ArrayBuffer>) => ArrayLike<number> = (bytes) =>
    crypto.getRandomValues(bytes),
): MarkerSource {
  return () => {
    const bytes = fill(new Uint8Array(MARKER_BYTES));
    let marker = '';
    for (const byte of Array.from(bytes)) marker += byte.toString(16).padStart(2, '0');
    return marker.toUpperCase();
  };
}
