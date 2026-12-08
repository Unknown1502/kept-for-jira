export type DomainErrorCode =
  | 'VALIDATION_FAILED'
  | 'INVALID_TRANSITION'
  | 'INVARIANT_VIOLATION'
  | 'REASON_REQUIRED'
  | 'IMMUTABLE_IN_STATE';

/** Only primitive, non-sensitive context may be attached: it can end up in logs. */
export type ErrorContext = Readonly<Record<string, string | number | boolean | null>>;

/**
 * Typed domain failure. `message` is written for developers and safe to show in a UI; it must
 * never embed ARR, contract text, customer notes, emails or tokens.
 */
export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly field: string | null;
  readonly context: ErrorContext;

  constructor(
    code: DomainErrorCode,
    message: string,
    options: { field?: string; context?: ErrorContext } = {},
  ) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.field = options.field ?? null;
    this.context = options.context ?? {};
  }
}

export function validationError(field: string, message: string): DomainError {
  return new DomainError('VALIDATION_FAILED', message, { field });
}
