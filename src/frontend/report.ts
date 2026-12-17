import { writeConsole } from './console-sink';
import { DiagnosticsLog, createFailure, newReference } from './diagnostics';
import type { Failure, FailureFields } from './diagnostics';

/** Failures seen in this page session (memory only: nothing is written to browser storage). */
export const diagnosticsLog = new DiagnosticsLog();

/**
 * Records a failure and writes one console line for it. A repeat of a failure already reported
 * moments ago returns the first report (same reference) and writes nothing again.
 */
export function report(fields: FailureFields): Failure {
  const made = createFailure(fields, new Date(), newReference());
  const { failure, duplicate } = diagnosticsLog.record(made, Date.now());
  if (!duplicate) writeConsole(failure);
  return failure;
}
