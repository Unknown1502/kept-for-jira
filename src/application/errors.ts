/**
 * Infrastructure failures the application layer must tell apart from "expected" domain errors.
 * Messages are safe to log and show: they never contain SQL parameters, ARR or free text.
 */
export type PersistenceErrorCode = 'DUPLICATE' | 'CORRUPT_ROW' | 'UNAVAILABLE' | 'UNEXPECTED';

export class PersistenceError extends Error {
  readonly code: PersistenceErrorCode;
  readonly context: Readonly<Record<string, string | number | boolean | null>>;

  constructor(
    code: PersistenceErrorCode,
    message: string,
    context: Readonly<Record<string, string | number | boolean | null>> = {},
  ) {
    super(message);
    this.name = 'PersistenceError';
    this.code = code;
    this.context = context;
  }
}
