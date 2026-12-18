import { ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import { getAcceptanceSetup } from './acceptance-setup';
import type { AcceptanceSetup } from './acceptance-setup';
import { getAutomationStatus } from './automation-status';
import type { AutomationItem } from './automation-status';
import { loadPortfolio } from './presentation/portfolio';
import type { Loaded } from './presentation/portfolio';
import type { Caller, Deps } from './ports';
import { EDITOR_GROUP_KEY } from './settings-service';
import { isEditor } from './support';

/**
 * The first-time checklist. Every state is derived from what is stored or what Jira and the
 * platform report right now: a step is never "completed" because a screen was visited or a
 * button was pressed. What the app cannot see is "unavailable", not "completed".
 */
export type SetupState =
  'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED' | 'NEEDS_ATTENTION' | 'UNAVAILABLE';

/** Where the person goes to do the step. The screen decides how; no URL travels in the data. */
export type SetupTarget = 'create' | 'ledger' | 'unlinked' | 'settings' | 'automation';

export interface SetupStep {
  readonly key: 'editors' | 'record' | 'activate' | 'link' | 'acceptance' | 'events';
  readonly title: string;
  readonly state: SetupState;
  /** One sentence of the evidence behind the state. */
  readonly evidence: string;
  readonly target: SetupTarget | null;
  /** What the app cannot verify from inside Jira, in plain words. */
  readonly note: string | null;
}

export interface SetupStatus {
  readonly steps: readonly SetupStep[];
  /** Every step the caller can see is completed. */
  readonly complete: boolean;
  /** Counts are from the first commitments only; there are more than the app reads at once. */
  readonly truncated: boolean;
}

const ADMIN_ONLY = 'Only a Jira administrator can see this.';

const n = (count: number, one: string, many: string): string =>
  `${String(count)} ${count === 1 ? one : many}`;

function editorsStep(groupChosen: boolean, admin: boolean, editor: boolean): SetupStep {
  const base = { key: 'editors', title: 'Choose who can record commitments' } as const;
  if (!groupChosen) {
    return {
      ...base,
      state: 'NOT_STARTED',
      evidence: admin
        ? 'No editor group is chosen, so nobody can record commitments yet. Choose a Jira group in Settings.'
        : 'No editor group is chosen, so nobody can record commitments yet. Ask a Jira administrator to choose one.',
      target: admin ? 'settings' : null,
      note: null,
    };
  }
  return {
    ...base,
    state: 'COMPLETED',
    evidence: 'An editor group is chosen. Its members can record and change commitments.',
    target: null,
    note: editor
      ? null
      : 'You are not in that group, so Kept shows you as a viewer. Ask an administrator to add you.',
  };
}

function recordStep(total: number, editor: boolean): SetupStep {
  const base = { key: 'record', title: 'Record a customer commitment', note: null } as const;
  if (total > 0) {
    return {
      ...base,
      state: 'COMPLETED',
      evidence: `${n(total, 'commitment is', 'commitments are')} recorded.`,
      target: null,
    };
  }
  return {
    ...base,
    state: 'NOT_STARTED',
    evidence: editor
      ? 'Nothing is recorded yet. Add one, or import a CSV.'
      : 'Nothing is recorded yet. A Commitment Editor can add the first one.',
    target: editor ? 'create' : null,
  };
}

function activateStep(total: number, drafts: number): SetupStep {
  const base = {
    key: 'activate',
    title: 'Activate it so Kept can forecast it',
    note: null,
  } as const;
  if (total === 0) {
    return { ...base, state: 'NOT_STARTED', evidence: 'Record a commitment first.', target: null };
  }
  if (drafts === total) {
    return {
      ...base,
      state: 'IN_PROGRESS',
      evidence: `${n(drafts, 'commitment is a draft', 'commitments are drafts')}. A draft is not forecast.`,
      target: 'ledger',
    };
  }
  return {
    ...base,
    state: 'COMPLETED',
    evidence: `${n(total - drafts, 'commitment is', 'commitments are')} past draft and being forecast.`,
    target: null,
  };
}

function linkStep(
  counts: { total: number; scope: number; linked: number; unlinkedActive: number },
  editor: boolean,
): SetupStep {
  const base = { key: 'link', title: 'Link the Jira work that delivers it', note: null } as const;
  const { total, scope, linked, unlinkedActive } = counts;
  if (total === 0) {
    return { ...base, state: 'NOT_STARTED', evidence: 'Record a commitment first.', target: null };
  }
  if (unlinkedActive > 0) {
    return {
      ...base,
      state: 'NEEDS_ATTENTION',
      evidence: `${n(unlinkedActive, 'active commitment has', 'active commitments have')} no linked Jira work, so there is nothing to forecast from.`,
      target: 'unlinked',
    };
  }
  if (scope === 0 || linked === scope) {
    return {
      ...base,
      state: 'COMPLETED',
      evidence:
        scope === 0
          ? 'No open commitment needs linked work.'
          : `All ${String(scope)} open commitments have linked Jira work.`,
      target: null,
    };
  }
  return {
    ...base,
    state: linked === 0 ? 'NOT_STARTED' : 'IN_PROGRESS',
    evidence: `${String(linked)} of ${String(scope)} open commitments have linked Jira work.`,
    target: editor ? 'unlinked' : null,
  };
}

const ACCEPTANCE_NOTE =
  'Kept cannot see from inside Jira whether the request type is shown on your portal. Open the portal to check.';

function acceptanceStep(setup: Result<AcceptanceSetup> | null): SetupStep {
  const base = { key: 'acceptance', title: 'Set up customer acceptance (optional)' } as const;
  if (setup === null) {
    return { ...base, state: 'UNAVAILABLE', evidence: ADMIN_ONLY, target: null, note: null };
  }
  if (!setup.ok) {
    return {
      ...base,
      state: 'UNAVAILABLE',
      evidence: 'The acceptance settings could not be read right now. Try again.',
      target: null,
      note: null,
    };
  }
  const s = setup.value;
  const missing: string[] = [];
  if (s.serviceDeskId === null) missing.push('a service desk');
  if (s.requestTypeId === null) missing.push('a request type');
  const noContact = s.customers.filter((c) => c.contactAccountId === null).length;
  if (noContact > 0) missing.push(`a portal customer for ${n(noContact, 'customer', 'customers')}`);
  if (s.ready) {
    return {
      ...base,
      state: 'COMPLETED',
      evidence:
        'A service desk and request type are chosen and every customer has a portal contact.',
      target: null,
      note: ACCEPTANCE_NOTE,
    };
  }
  const untouched =
    s.serviceDeskId === null && s.requestTypeId === null && noContact === s.customers.length;
  return {
    ...base,
    state: untouched ? 'NOT_STARTED' : 'IN_PROGRESS',
    evidence: `Still needed: ${missing.join(', ')}.`,
    target: 'settings',
    note: null,
  };
}

/** The automations that keep forecasts current. Notifications and acceptance have their own steps. */
const FORECAST_KEYS = [
  'issue-changes',
  'issue-deleted',
  'release-changes',
  'daily-check',
  'schema',
];

function eventsStep(status: Result<{ items: readonly AutomationItem[] }> | null): SetupStep {
  const base = { key: 'events', title: 'Confirm Jira changes reach Kept', note: null } as const;
  if (status === null) {
    return { ...base, state: 'UNAVAILABLE', evidence: ADMIN_ONLY, target: null };
  }
  if (!status.ok) {
    return {
      ...base,
      state: 'UNAVAILABLE',
      evidence: 'The automation record could not be read right now. Try again.',
      target: null,
    };
  }
  const mine = status.value.items.filter((i) => FORECAST_KEYS.includes(i.key));
  const attention = mine.filter((i) => i.state === 'ATTENTION');
  if (attention.length > 0) {
    return {
      ...base,
      state: 'NEEDS_ATTENTION',
      evidence: `${attention.map((i) => i.name).join(', ')}: see Automation for what failed.`,
      target: 'automation',
    };
  }
  const seen = mine.some(
    (i) => (i.key === 'issue-changes' || i.key === 'release-changes') && i.state === 'OBSERVED',
  );
  return seen
    ? {
        ...base,
        state: 'COMPLETED',
        evidence: 'A Jira change has been received and processed.',
        target: null,
      }
    : {
        ...base,
        state: 'IN_PROGRESS',
        evidence:
          'No Jira change has been received yet. Update a linked issue or release and check again.',
        target: 'automation',
      };
}

export async function getSetupStatus(deps: Deps, caller: Caller): Promise<Result<SetupStatus>> {
  return ok((await setupStatusFor(deps, caller, await loadPortfolio(deps))).status);
}

/**
 * The same checklist from a portfolio that is already loaded, so a screen that needs both the
 * portfolio and the setup state does not read every commitment twice. `admin` says whether the
 * admin-only steps could be read at all.
 */
export async function setupStatusFor(
  deps: Deps,
  caller: Caller,
  portfolio: { readonly items: readonly Loaded[]; readonly truncated: boolean },
): Promise<{ readonly status: SetupStatus; readonly admin: boolean }> {
  const [editor, admin, editorGroup] = await Promise.all([
    isEditor(deps, caller),
    deps.authorizer.isJiraAdmin(caller.accountId).catch(() => false),
    deps.settings.get(EDITOR_GROUP_KEY),
  ]);
  const items = portfolio.items;
  const scoped = items.filter(
    (l) => l.commitment.lifecycleState === 'DRAFT' || l.commitment.lifecycleState === 'ACTIVE',
  );
  const counts = {
    total: items.length,
    scope: scoped.length,
    linked: scoped.filter((l) => l.links.length > 0).length,
    unlinkedActive: scoped.filter(
      (l) => l.commitment.lifecycleState === 'ACTIVE' && l.links.length === 0,
    ).length,
  };
  const drafts = items.filter((l) => l.commitment.lifecycleState === 'DRAFT').length;

  const [acceptance, automation] = admin
    ? await Promise.all([getAcceptanceSetup(deps, caller), getAutomationStatus(deps, caller)])
    : [null, null];

  const steps: SetupStep[] = [
    editorsStep(editorGroup !== null && editorGroup.trim() !== '', admin, editor),
    recordStep(items.length, editor),
    activateStep(items.length, drafts),
    linkStep(counts, editor),
    acceptanceStep(acceptance),
    eventsStep(automation),
  ];
  // Acceptance is optional: it never keeps the checklist open.
  const required = steps.filter((s) => s.key !== 'acceptance' && s.state !== 'UNAVAILABLE');
  return {
    status: {
      steps,
      complete: required.every((s) => s.state === 'COMPLETED'),
      truncated: portfolio.truncated,
    },
    admin,
  };
}
