/* eslint-disable no-console -- the one place the browser UI writes to the console (see report.ts) */
import type { Failure } from './diagnostics';

/**
 * Writes one sanitised line per failure to the browser console, so a person with DevTools open can
 * find the failing step, resolver and reference. The `Failure` is already free of payloads, tokens,
 * stack traces and personal data; nothing else is ever written here.
 */
export function writeConsole(failure: Failure): void {
  const parts = [
    `[kept] ${failure.reference}`,
    `${failure.step}/${failure.category}`,
    failure.resolver === null ? null : `resolver=${failure.resolver}`,
    failure.code === null ? null : `code=${failure.code}`,
    failure.durationMs === null ? null : `${String(failure.durationMs)}ms`,
    failure.message,
  ].filter((part): part is string => part !== null);
  console.warn(parts.join(' | '));
}
