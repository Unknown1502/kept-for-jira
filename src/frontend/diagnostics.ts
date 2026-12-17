/**
 * Frontend failure diagnostics. Pure: no browser, bridge or React imports, so every rule here is
 * unit tested. A `Failure` is what a person at support can be sent: where it failed, which
 * resolver, a code, a reference and a time. It never carries a stack trace, a request payload,
 * a token, an address, an ARR value or SQL. Free text from a thrown error is sanitised first.
 */

/** The point of the start-up (or later life) of the app that failed. */
export type FailureStep = 'boot' | 'theme' | 'context' | 'user' | 'data' | 'render' | 'runtime';

export type FailureCategory =
  /** The Forge bridge is not present: the page is not running inside a Forge iframe. */
  | 'bridge-unavailable'
  /** `invoke` rejected: the platform could not run or reach the resolver. */
  | 'invocation-failed'
  /** The resolver answered, but not with Kept's response envelope. */
  | 'invalid-response'
  /** The resolver answered with its own generic "internal" error. */
  | 'backend-error'
  | 'timeout'
  /** A React component threw while rendering. */
  | 'render'
  /** A script, style or dynamic module could not be loaded. */
  | 'asset'
  /** An uncaught error or unhandled promise rejection outside React. */
  | 'runtime';

export interface Failure {
  /** Quotable reference, e.g. `KEPT-3FA91C20`. */
  readonly reference: string;
  readonly step: FailureStep;
  readonly category: FailureCategory;
  /** The resolver function name, when the failure belongs to one. */
  readonly resolver: string | null;
  readonly code: string | null;
  /** Already sanitised: safe to show and to copy. */
  readonly message: string;
  readonly retryable: boolean;
  readonly durationMs: number | null;
  /** ISO-8601 UTC instant. */
  readonly at: string;
}

export type FailureFields = Omit<Failure, 'reference' | 'at'>;

const MAX_MESSAGE = 200;

/**
 * Makes free text safe to display and copy: drops URL queries and fragments, mail addresses and
 * long opaque tokens, collapses whitespace and bounds the length. Conservative on purpose: a
 * message that loses a little detail is better than one that leaks a credential.
 */
export function sanitize(input: unknown): string {
  const text = typeof input === 'string' ? input : '';
  return text
    .replace(/https?:\/\/[^\s"'<>)]+/gi, (url) => {
      const end = url.search(/[?#]/);
      return end === -1 ? url : url.slice(0, end);
    })
    .replace(/[^\s@"'<>]+@[^\s@"'<>]+\.[^\s@"'<>]+/g, '[address]')
    .replace(/\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '[credential]')
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, '[token]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_MESSAGE);
}

/** `KEPT-` plus 8 upper-case hex characters from the given bytes. */
export function referenceFrom(bytes: ArrayLike<number>): string {
  let out = '';
  for (let i = 0; i < 4; i += 1) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return `KEPT-${out.toUpperCase()}`;
}

/** A fresh reference. Uses the platform's CSPRNG when present; a reference is not a secret. */
export function newReference(): string {
  const bytes = new Uint8Array(4);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return referenceFrom(bytes);
}

export function createFailure(fields: FailureFields, now: Date, reference: string): Failure {
  return { ...fields, message: sanitize(fields.message), reference, at: now.toISOString() };
}

const BRIDGE_ABSENT = /unable to establish a connection with the custom ui bridge/i;
const RATE_LIMITED = /rate limited|too many requests/i;
const MODULE_LOAD = /dynamically imported module|importing a module script failed|loading chunk/i;

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return '';
}

/**
 * Classifies a rejected `invoke` (or any thrown value) into a category. Only the message is read,
 * and only after sanitising; the stack is never kept.
 */
export function classifyThrown(
  error: unknown,
  context: { step: FailureStep; resolver: string | null; durationMs: number | null },
): FailureFields {
  const raw = messageOf(error);
  const base = { step: context.step, resolver: context.resolver, durationMs: context.durationMs };
  if (BRIDGE_ABSENT.test(raw)) {
    return {
      ...base,
      category: 'bridge-unavailable',
      code: 'NO_BRIDGE',
      message: 'Kept is not running inside a Forge page, so it cannot reach Jira.',
      retryable: false,
    };
  }
  if (MODULE_LOAD.test(raw)) {
    return {
      ...base,
      category: 'asset',
      code: 'MODULE_LOAD',
      message: 'A part of Kept could not be loaded.',
      retryable: true,
    };
  }
  if (RATE_LIMITED.test(raw)) {
    return {
      ...base,
      category: 'invocation-failed',
      code: 'RATE_LIMITED',
      message: 'Kept is sending requests too quickly. Wait a moment and try again.',
      retryable: true,
    };
  }
  const name = error instanceof Error ? error.name : typeof error;
  return {
    ...base,
    category: 'invocation-failed',
    code: sanitize(name).slice(0, 40) || 'ERROR',
    message: sanitize(raw) || 'The request to Kept did not complete.',
    retryable: true,
  };
}

export function timeoutFailure(
  context: { step: FailureStep; resolver: string | null },
  durationMs: number,
): FailureFields {
  return {
    step: context.step,
    resolver: context.resolver,
    durationMs,
    category: 'timeout',
    code: 'TIMEOUT',
    message: 'Kept did not answer in time.',
    retryable: true,
  };
}

/** What a failure looks like to the user when no better wording is available. */
export function userMessage(failure: Pick<Failure, 'category'>): string {
  switch (failure.category) {
    case 'bridge-unavailable':
      return 'Kept could not connect to Jira. Open it from the Apps menu in Jira.';
    case 'timeout':
      return 'Kept took too long to answer. Check your connection and try again.';
    case 'invalid-response':
      return 'Kept received an answer it could not read. Try again, and share the reference if it continues.';
    case 'asset':
      return 'A part of Kept could not be loaded. Reload the page.';
    case 'render':
      return 'Something on this screen failed to draw. Your data is safe.';
    default:
      return 'Kept could not complete that request. Try again, and share the reference if it continues.';
  }
}

/**
 * Keeps the most recent failures and folds repeats of the same failure into the first report, so
 * one fault shows one reference instead of a flood. A repeat inside the window returns the
 * original failure and `duplicate: true`.
 */
export class DiagnosticsLog {
  private readonly items: Failure[] = [];
  private readonly lastSeen = new Map<string, { at: number; failure: Failure }>();

  constructor(
    private readonly max = 20,
    private readonly windowMs = 5000,
  ) {}

  record(failure: Failure, nowMs: number): { failure: Failure; duplicate: boolean } {
    const key = [failure.step, failure.category, failure.resolver, failure.code, failure.message]
      .map((part) => part ?? '')
      .join('|');
    const previous = this.lastSeen.get(key);
    if (previous !== undefined && nowMs - previous.at < this.windowMs) {
      return { failure: previous.failure, duplicate: true };
    }
    this.lastSeen.set(key, { at: nowMs, failure });
    this.items.push(failure);
    if (this.items.length > this.max) this.items.shift();
    return { failure, duplicate: false };
  }

  recent(): readonly Failure[] {
    return [...this.items];
  }
}

export interface DiagnosticsContext {
  readonly version: string;
  readonly environment: string;
}

/** The text a person copies to support. Fixed fields only. */
export function formatDiagnostics(
  failures: readonly Failure[],
  context: DiagnosticsContext,
): string {
  const lines = [
    'Kept diagnostics',
    `Application version: ${context.version}`,
    `Environment: ${context.environment}`,
  ];
  if (failures.length === 0) lines.push('No failures recorded in this session.');
  for (const f of failures) {
    lines.push(
      '',
      `Reference: ${f.reference}`,
      `Time: ${f.at}`,
      `Step: ${f.step}`,
      `Category: ${f.category}`,
      `Resolver: ${f.resolver ?? 'n/a'}`,
      `Code: ${f.code ?? 'n/a'}`,
      `Retryable: ${f.retryable ? 'yes' : 'no'}`,
      `Duration: ${f.durationMs === null ? 'n/a' : `${String(f.durationMs)} ms`}`,
      `Message: ${f.message}`,
    );
  }
  return lines.join('\n');
}
