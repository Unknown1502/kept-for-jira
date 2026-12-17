import type { ApiResponse } from '../application/api';
import { classifyThrown, sanitize } from './diagnostics';
import type { Failure, FailureFields } from './diagnostics';

/**
 * Start-up as explicit steps instead of one spinner: find out which Jira module opened the page
 * (`context`), then, for the full app only, who the user is (`user`). Each step that succeeds is
 * remembered in `Progress`, so a retry resumes at the step that failed instead of repeating the
 * ones that worked. Data for the first screen is loaded by that screen, which shows its own state.
 * Nothing here decides who may do what; the server does that on every call.
 */
export type Surface = 'panel' | 'portal' | 'page';
export type StartupStep = 'context' | 'user';

export const STARTUP_STEPS: readonly { readonly step: StartupStep; readonly label: string }[] = [
  { step: 'context', label: 'Connecting to Jira' },
  { step: 'user', label: 'Checking your access' },
];

export interface Me {
  readonly isEditor: boolean;
  readonly isAdmin: boolean;
  readonly currency: string;
  readonly timeZone: string;
}

export interface Progress {
  readonly context: { readonly surface: Surface; readonly environment: string } | null;
  readonly me: Me | null;
}

export const FRESH: Progress = { context: null, me: null };

export interface StartupDeps {
  readonly getContext: () => Promise<unknown>;
  readonly whoAmI: () => Promise<ApiResponse<Me>>;
  readonly report: (fields: FailureFields) => Failure;
}

export type StartupResult =
  | {
      readonly ok: true;
      readonly surface: Surface;
      readonly environment: string;
      readonly me: Me | null;
      readonly progress: Progress;
    }
  | {
      readonly ok: false;
      readonly step: StartupStep;
      readonly failure: Failure;
      readonly progress: Progress;
    };

function surfaceOf(type: unknown): Surface {
  if (type === 'jira:issueContext') return 'panel';
  if (type === 'jiraServiceManagement:portalRequestDetail') return 'portal';
  return 'page';
}

export async function runStartup(
  deps: StartupDeps,
  from: Progress,
  onStep: (step: StartupStep) => void,
): Promise<StartupResult> {
  let progress = from;

  if (progress.context === null) {
    onStep('context');
    const started = Date.now();
    let raw: unknown;
    try {
      raw = await deps.getContext();
    } catch (error) {
      return {
        ok: false,
        step: 'context',
        failure: deps.report(
          classifyThrown(error, {
            step: 'context',
            resolver: null,
            durationMs: Date.now() - started,
          }),
        ),
        progress,
      };
    }
    if (typeof raw !== 'object' || raw === null) {
      return {
        ok: false,
        step: 'context',
        failure: deps.report({
          step: 'context',
          category: 'invalid-response',
          resolver: null,
          code: 'BAD_CONTEXT',
          message: 'Jira did not say which Kept screen was opened.',
          retryable: true,
          durationMs: Date.now() - started,
        }),
        progress,
      };
    }
    const { extension, environmentType } = raw as {
      extension?: unknown;
      environmentType?: unknown;
    };
    const type =
      typeof extension === 'object' && extension !== null
        ? (extension as { type?: unknown }).type
        : undefined;
    const environment = sanitize(environmentType).slice(0, 24) || 'unknown';
    progress = { ...progress, context: { surface: surfaceOf(type), environment } };
  }

  const { surface, environment } = progress.context ?? {
    surface: 'page' as const,
    environment: '',
  };

  if (surface === 'page' && progress.me === null) {
    onStep('user');
    const answer = await deps.whoAmI();
    if (!answer.ok) {
      const attached = (answer.error as { failure?: Failure }).failure;
      const failure =
        attached ??
        deps.report({
          step: 'user',
          category: 'backend-error',
          resolver: 'whoAmI',
          code: answer.error.code,
          message: answer.error.message,
          retryable: false,
          durationMs: null,
        });
      return { ok: false, step: 'user', failure, progress };
    }
    progress = { ...progress, me: answer.data };
  }

  return { ok: true, surface, environment, me: progress.me, progress };
}
