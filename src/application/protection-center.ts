import { assessEvidence } from '../domain/forecast/evidence-quality';
import type { IssueEvidence } from '../domain/forecast/evidence-quality';
import { analyseDrift } from '../domain/forecast/forecast-drift';
import type { DateOnly, IsoInstant } from '../domain/shared/dates';
import { ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import { getDisplaySettings } from './display-settings';
import { driftPointsOf } from './forecast-drift';
import type { Caller, CommitmentLink, Deps } from './ports';
import { acceptanceFor, acceptanceNeedsEditor } from './presentation/dimensions';
import { dayOf, loadPortfolio } from './presentation/portfolio';
import type { Loaded } from './presentation/portfolio';
import { riskDisplay } from './presentation/status';
import { rankProtectionActions } from './protection-actions';
import type {
  AcceptanceStage,
  ConfigGap,
  EvidenceReadState,
  ProtectionAction,
  ProtectionPromise,
} from './protection-actions';
import { setupStatusFor } from './setup-status';
import type { SetupStep } from './setup-status';
import { isEditor, loadForecastConfig } from './support';
import { commitmentReference } from './views';

/** Distinct Jira issues read for evidence in one view. The rest are reported as not checked. */
export const MAX_EVIDENCE_ISSUES = 40;

export const UNABLE = 'Unable to evaluate this area.';

export interface CoverageArea {
  readonly key: 'FORECASTS' | 'JIRA_EVIDENCE' | 'ACCEPTANCE' | 'SETUP';
  readonly label: string;
  /** EVALUATED: fully read. PARTIAL: read, but not everything. UNAVAILABLE: could not be read at all. */
  readonly state: 'EVALUATED' | 'PARTIAL' | 'UNAVAILABLE';
  readonly note: string;
}

export interface ProtectionCenterView {
  readonly generatedOn: DateOnly;
  readonly canEdit: boolean;
  /** Every commitment recorded, whatever its state. */
  readonly tracked: number;
  /** Active promises and delivered ones still waiting for the customer. */
  readonly open: number;
  /** The newest stored evaluation behind this view. */
  readonly lastEvaluatedAt: IsoInstant | null;
  /** That evaluation's calendar day in the installation time zone. */
  readonly lastEvaluatedOn: DateOnly | null;
  readonly actions: readonly ProtectionAction[];
  readonly coverage: readonly CoverageArea[];
}

const STAGE: Readonly<Record<string, AcceptanceStage>> = {
  'Not requested': 'NOT_REQUESTED',
  'Awaiting response': 'AWAITING_RESPONSE',
  'Gap reported': 'GAP_REPORTED',
  Accepted: 'ACCEPTED',
};

const plural = (n: number, word: string): string => `${String(n)} ${word}${n === 1 ? '' : 's'}`;

interface EvidenceRead {
  readonly byIssue: ReadonlyMap<string, IssueEvidence>;
  readonly failed: boolean;
  readonly skippedIssues: number;
  readonly unverifiedIssues: number;
  readonly totalIssues: number;
}

/**
 * One Jira read per DISTINCT issue, never one per promise, worst promises first and capped, so a
 * promise that shares an issue with others costs nothing extra. What is skipped is counted.
 */
async function readEvidence(deps: Deps, active: readonly Loaded[]): Promise<EvidenceRead> {
  const ordered = active
    .filter((l) => l.links.length > 0)
    .sort(
      (a, b) =>
        (a.latest === null ? -1 : riskDisplay(a.latest.status).urgency) -
          (b.latest === null ? -1 : riskDisplay(b.latest.status).urgency) ||
        a.commitment.dueDate.localeCompare(b.commitment.dueDate) ||
        a.commitment.id.localeCompare(b.commitment.id),
    );
  const distinct = new Map<string, CommitmentLink>();
  for (const l of ordered)
    for (const k of l.links) if (!distinct.has(k.issueId)) distinct.set(k.issueId, k);
  const chosen = [...distinct.values()].slice(0, MAX_EVIDENCE_ISSUES);
  const totalIssues = distinct.size;
  const skippedIssues = totalIssues - chosen.length;
  if (chosen.length === 0) {
    return {
      byIssue: new Map(),
      failed: false,
      skippedIssues: 0,
      unverifiedIssues: 0,
      totalIssues,
    };
  }
  try {
    const read = await deps.evidence.read(chosen);
    const byIssue = new Map(read.map((e) => [e.issueId, e]));
    const unverified = read.filter((e) => e.read !== 'OK').length;
    return {
      byIssue,
      failed: unverified === read.length,
      skippedIssues,
      unverifiedIssues: unverified,
      totalIssues,
    };
  } catch {
    deps.logger.error('protection.evidence_read_failed', {});
    return { byIssue: new Map(), failed: true, skippedIssues, unverifiedIssues: 0, totalIssues };
  }
}

function evidenceFor(
  l: Loaded,
  read: EvidenceRead,
  today: DateOnly,
): ProtectionPromise['evidence'] {
  if (l.links.length === 0) return { state: 'NOT_CHECKED', flags: [] };
  if (read.failed) return { state: 'UNAVAILABLE', flags: [] };
  const seen: IssueEvidence[] = [];
  for (const k of l.links) {
    const e = read.byIssue.get(k.issueId);
    if (e !== undefined) seen.push({ ...e, role: k.role });
  }
  const state: EvidenceReadState =
    seen.length === 0 ? 'NOT_CHECKED' : seen.length === l.links.length ? 'CHECKED' : 'PARTIAL';
  return { state, flags: state === 'NOT_CHECKED' ? [] : assessEvidence(seen, today).flags };
}

const GAP_KEYS = ['editors', 'acceptance', 'events'] as const;

function gapOf(step: SetupStep, waitingForCustomers: boolean): ConfigGap | null {
  if (!GAP_KEYS.some((k) => k === step.key)) return null;
  if (step.state === 'COMPLETED' || step.state === 'UNAVAILABLE') return null;
  if (step.target !== 'settings' && step.target !== 'automation') return null;
  // Acceptance is optional until a delivered promise is actually waiting on a customer.
  if (step.key === 'acceptance' && !waitingForCustomers) return null;
  return {
    key: step.key,
    title: step.title,
    detail: step.evidence,
    target: step.target,
    blocking: step.key === 'editors' || (step.key === 'events' && step.state === 'NEEDS_ATTENTION'),
  };
}

/**
 * READ ONLY. The ranked list of customer promises that need protection today, built from the
 * stored forecasts, a bounded Jira evidence read, the stored acceptance state and the setup state.
 * It opens nothing, saves nothing, notifies nobody and carries no ARR. An area that could not be
 * read is reported as such, never as "no problems".
 */
export async function getProtectionCenter(
  deps: Deps,
  caller: Caller,
): Promise<Result<ProtectionCenterView>> {
  const [editor, display, config, portfolio] = await Promise.all([
    isEditor(deps, caller),
    getDisplaySettings(deps),
    loadForecastConfig(deps),
    loadPortfolio(deps),
  ]);
  const today = deps.clock.today();
  const tz = display.timeZone;
  const items = portfolio.items;
  const active = items.filter((l) => l.commitment.lifecycleState === 'ACTIVE');
  const delivered = items.filter(
    (l) => l.commitment.lifecycleState === 'DELIVERED_PENDING_ACCEPTANCE',
  );

  // Customer acceptance of delivered promises.
  const stages = new Map<string, AcceptanceStage>();
  let acceptanceUnavailable = false;
  try {
    // Delivered promises, plus active ones in a later cycle: those may be held after a gap report.
    const afterGap = active.filter((l) => l.commitment.deliveryCycle >= 2);
    for (const l of [...delivered, ...afterGap]) {
      const label = await acceptanceFor(deps, l.commitment);
      const needsEditor = await acceptanceNeedsEditor(deps, l.commitment);
      stages.set(l.commitment.id, needsEditor ? 'NEEDS_EDITOR' : (STAGE[label] ?? 'NOT_REQUESTED'));
    }
  } catch {
    deps.logger.error('protection.acceptance_read_failed', {});
    acceptanceUnavailable = true;
  }

  const [evidence, setup] = await Promise.all([
    readEvidence(deps, active),
    setupStatusFor(deps, caller, portfolio).catch(() => null),
  ]);
  if (setup === null) deps.logger.error('protection.setup_read_failed', {});

  const promiseOf = (l: Loaded, lifecycle: ProtectionPromise['lifecycle']): ProtectionPromise => {
    const c = l.commitment;
    return {
      id: c.id,
      reference: commitmentReference(c.id, c.reference),
      customerName: c.customerName,
      title: c.title,
      ownerAccountId: c.ownerAccountId,
      dueDate: c.dueDate,
      lifecycle,
      status: l.latest?.status ?? null,
      slackDays: l.latest?.slackDays ?? null,
      forecastDate: l.latest?.forecastDate ?? null,
      evaluatedAt: l.latest?.computedAt ?? null,
      evaluatedOn: l.latest === null ? null : dayOf(l.latest.computedAt, tz),
      unknownDetail: l.latest?.errorDetail ?? null,
      issueKeys: l.links.map((k) => k.issueKey),
      releaseDrivers: l.drivers
        .filter((d) => d.kind === 'FIX_VERSION_RELEASE' && d.label !== null)
        .map((d) => ({ issueKey: d.issueKey, label: d.label ?? '', date: d.date })),
      drift: lifecycle === 'ACTIVE' ? analyseDrift(driftPointsOf(l.history)) : null,
      acceptance: stages.get(c.id) ?? 'NOT_REQUESTED',
      evidence:
        lifecycle === 'ACTIVE'
          ? evidenceFor(l, evidence, today)
          : { state: 'NOT_CHECKED', flags: [] },
    };
  };

  const promises = [
    ...active.map((l) => promiseOf(l, 'ACTIVE')),
    ...(acceptanceUnavailable
      ? []
      : delivered.map((l) => promiseOf(l, 'DELIVERED_PENDING_ACCEPTANCE'))),
  ];
  const admin = setup?.admin ?? false;
  const configGaps = (admin ? (setup?.status.steps ?? []) : [])
    .map((s) => gapOf(s, delivered.length > 0))
    .filter((g): g is ConfigGap => g !== null);

  const actions = rankProtectionActions({
    today,
    riskMarginDays: config.riskMarginDays,
    unplannedWindowDays: config.unplannedWindowDays,
    promises,
    configGaps,
  });

  const never = active.filter((l) => l.latest === null).length;
  const coverage: CoverageArea[] = [
    {
      key: 'FORECASTS',
      label: 'Stored forecasts',
      state: portfolio.truncated ? 'PARTIAL' : 'EVALUATED',
      note: `${plural(active.length, 'active promise')} read from the latest stored evaluation${never === 0 ? '' : `; ${String(never)} never evaluated`}.${portfolio.truncated ? ' Only the first commitments are read; there are more.' : ''}`,
    },
    evidenceArea(evidence),
    acceptanceUnavailable
      ? { key: 'ACCEPTANCE', label: 'Customer acceptance', state: 'UNAVAILABLE', note: UNABLE }
      : {
          key: 'ACCEPTANCE',
          label: 'Customer acceptance',
          state: 'EVALUATED',
          note:
            delivered.length === 0
              ? 'No delivered promise is waiting on a customer.'
              : `${plural(delivered.length, 'delivered promise')} waiting on a customer, read from stored acceptance.`,
        },
    setup === null
      ? { key: 'SETUP', label: 'Setup', state: 'UNAVAILABLE', note: UNABLE }
      : {
          key: 'SETUP',
          label: 'Setup',
          state: admin ? 'EVALUATED' : 'PARTIAL',
          note: admin
            ? 'Editor group, customer acceptance and automation setup checked.'
            : 'Setup checks are only visible to a Jira administrator, so none are shown here.',
        },
  ];

  const stamps = items.flatMap((l) => (l.latest === null ? [] : [l.latest.computedAt]));
  const lastEvaluatedAt = [...stamps].sort((a, b) => b.localeCompare(a))[0] ?? null;
  return ok({
    generatedOn: today,
    canEdit: editor,
    tracked: items.length,
    open: active.length + delivered.length,
    lastEvaluatedAt,
    lastEvaluatedOn: lastEvaluatedAt === null ? null : dayOf(lastEvaluatedAt, tz),
    actions,
    coverage,
  });
}

function evidenceArea(e: EvidenceRead): CoverageArea {
  const base = { key: 'JIRA_EVIDENCE', label: 'Jira delivery evidence' } as const;
  if (e.totalIssues === 0) {
    return {
      ...base,
      state: 'EVALUATED',
      note: 'No active promise has linked Jira work to check.',
    };
  }
  if (e.failed) return { ...base, state: 'UNAVAILABLE', note: UNABLE };
  const read = e.byIssue.size;
  const bits = [
    `${String(read - e.unverifiedIssues)} of ${plural(e.totalIssues, 'linked issue')} checked`,
  ];
  if (e.unverifiedIssues > 0)
    bits.push(
      `${plural(e.unverifiedIssues, 'issue')} could not be read and are not counted as healthy`,
    );
  if (e.skippedIssues > 0)
    bits.push(`${plural(e.skippedIssues, 'issue')} not checked to keep this view fast`);
  return {
    ...base,
    state: e.unverifiedIssues > 0 || e.skippedIssues > 0 ? 'PARTIAL' : 'EVALUATED',
    note: `${bits.join('; ')}.`,
  };
}
