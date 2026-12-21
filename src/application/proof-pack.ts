import type { AuditEvent } from '../domain/audit/audit-event';
import type { LifecycleState } from '../domain/commitments/commitment.entity';
import { assessEvidence } from '../domain/forecast/evidence-quality';
import type { EvidenceHeadline, IssueEvidence } from '../domain/forecast/evidence-quality';
import type { DeliveryFacts, LinkedIssueFact } from '../domain/forecast/forecast.types';
import type { DateOnly, IsoInstant } from '../domain/shared/dates';
import { notFound, validationError } from '../domain/shared/domain-error';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import { getDisplaySettings } from './display-settings';
import { getForecastDrift } from './forecast-drift';
import { readGapHold } from './gap-hold';
import type { ForecastDriftView } from './forecast-drift';
import type { Caller, CommitmentLink, Deps } from './ports';
import { ACCEPTANCE } from './presentation/commitment-view';
import { formatDate, slackText } from './presentation/format';
import { dayOf, deliveredOn, loadOne } from './presentation/portfolio';
import { lifecycleDisplay, riskDisplay } from './presentation/status';
import type { AcceptanceLabel } from './presentation/status';
import { loadForecastConfig } from './support';
import { commitmentReference } from './views';

/**
 * THE PROOF PACK: one commitment, as a customer accountability record. It is built here from an
 * explicit allow-list, field by field. It is NOT the commitment record and never serialises one:
 * no ARR, no consequence text, no contract reference, no customer organisation id, no internal
 * reasons or notes, no raw audit payloads. It is identical for every role.
 *
 * Four things stay apart on purpose: the contract date (a promise), the forecast (an estimate),
 * Jira work being resolved (a fact about Jira) and customer acceptance (a decision only the
 * customer makes). Anything that could not be read is labelled, never filled in.
 */

const AUDIT_LIMIT = 200;
const SYSTEM_ACTOR = 'system:kept';

export type ProofSectionKey = 'FORECAST' | 'EVIDENCE' | 'DRIFT' | 'ACCEPTANCE' | 'AUDIT';

export interface ProofSection {
  readonly key: ProofSectionKey;
  readonly label: string;
  readonly state: 'AVAILABLE' | 'UNAVAILABLE';
  readonly note: string | null;
}

export interface ProofActor {
  readonly kind: 'engine' | 'person' | 'customer';
  /** A Jira account id for a person, so the screen can show a name; null for the engine and customers. */
  readonly accountId: string | null;
}

export interface ProofIssue {
  readonly issueKey: string;
  readonly role: CommitmentLink['role'];
  readonly availability: 'OK' | 'NOT_ACCESSIBLE' | 'FAILED';
  /** Jira's own status words, or null when Jira did not answer. */
  readonly jiraStatus: string | null;
  readonly resolvedOn: DateOnly | null;
  /** Whether Jira reports an assignee. The name is not part of the report. */
  readonly assigned: boolean | null;
  readonly lastUpdated: DateOnly | null;
  readonly fixVersions: readonly {
    readonly name: string;
    readonly released: boolean;
    readonly releaseDate: DateOnly | null;
  }[];
}

export interface ProofAuditEntry {
  readonly at: IsoInstant;
  readonly atDay: DateOnly;
  readonly title: string;
  readonly detail: string | null;
  readonly actor: ProofActor;
  /** Where the change came from: the engine, a person in Kept, or the customer in the portal. */
  readonly source: 'Kept engine' | 'Person' | 'Customer';
}

export interface ProofPack {
  readonly generatedOn: DateOnly;
  readonly generatedAt: IsoInstant;
  /** INCOMPLETE as soon as any section could not be read. The report still shows what it has. */
  readonly status: 'COMPLETE' | 'INCOMPLETE';
  readonly sections: readonly ProofSection[];
  readonly promise: {
    readonly id: string;
    readonly reference: string;
    readonly customerName: string;
    readonly title: string;
    readonly description: string | null;
    /** The date in force now. */
    readonly contractDate: DateOnly;
    readonly graceDays: number;
    /** The date before any renegotiation; equal to `contractDate` when it was never moved. */
    readonly originalContractDate: DateOnly;
    readonly renegotiations: readonly {
      readonly atDay: DateOnly;
      readonly from: DateOnly;
      readonly to: DateOnly;
      readonly actor: ProofActor;
    }[];
    readonly ownerAccountId: string;
    readonly lifecycle: string;
    readonly lifecycleState: LifecycleState;
  };
  /** An ESTIMATE from the stored evaluation. Not a delivery date. */
  readonly forecast: {
    readonly evaluated: boolean;
    readonly risk: string | null;
    readonly forecastDate: DateOnly | null;
    readonly slackDays: number | null;
    /** The Promise Delta in words ("16 days of room"), or null. */
    readonly promiseDelta: string | null;
    readonly lastEvaluatedOn: DateOnly | null;
    /** The earliest stored forecast. It is not the contract signing date. */
    readonly original: { readonly forecastDate: DateOnly; readonly evaluatedOn: DateOnly } | null;
  };
  /** What Jira says about the work. Resolution in Jira is not customer acceptance. */
  readonly delivery: {
    readonly state: 'NOT_DELIVERED' | 'JIRA_WORK_RESOLVED';
    readonly jiraWorkResolvedOn: DateOnly | null;
    readonly note: string;
  };
  /** The customer's decision. Only a stored decision is shown. */
  readonly acceptance: {
    readonly label: AcceptanceLabel;
    readonly decidedOn: DateOnly | null;
    readonly note: string;
  };
  readonly evidence: {
    /** Both Jira reads (issue facts and evidence checks) succeeded. */
    readonly read: boolean;
    readonly readOn: DateOnly;
    readonly unavailableNote: string | null;
    readonly issues: readonly ProofIssue[];
    readonly headline: EvidenceHeadline | null;
    readonly flags: readonly {
      readonly issueKey: string;
      readonly title: string;
      readonly value: string;
    }[];
  };
  readonly drift: ForecastDriftView | null;
  readonly audit: { readonly entries: readonly ProofAuditEntry[]; readonly truncated: boolean };
  readonly notices: readonly string[];
}

const NOTICES: readonly string[] = [
  'The contract date is the date in the agreement. A forecast never replaces it.',
  'A forecast is an estimate made from the linked Jira work. It is not a delivery date.',
  'Work resolved in Jira is not customer acceptance. Only the customer can accept a delivery.',
];

// ---- audit allow-list -------------------------------------------------------------------------

function record(json: string | null): Record<string, unknown> {
  if (json === null) return {};
  try {
    const v: unknown = JSON.parse(json);
    return typeof v === 'object' && v !== null && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const word = (v: unknown): string | null => {
  const s = text(v);
  return s === null ? null : riskDisplay(s).label;
};

/** The only audit types a customer-facing report may carry, each with fixed wording. */
const SHOWN: ReadonlySet<AuditEvent['type']> = new Set<AuditEvent['type']>([
  'COMMITMENT_CREATED',
  'IMPORT_COMMITTED',
  'DISCOVERY_APPROVED',
  'COMMITMENT_ACTIVATED',
  'COMMITMENT_UPDATED',
  'COMMITMENT_RENEGOTIATED',
  'COMMITMENT_WAIVED',
  'LINK_ADDED',
  'LINK_REMOVED',
  'LINK_ISSUE_DELETED',
  'RISK_STATUS_CHANGED',
  'DELIVERY_DETECTED',
  'DELIVERY_REVOKED',
  'ACCEPTANCE_REQUESTED',
  'ACCEPTANCE_REQUEST_FAILED',
  'CUSTOMER_CONFIRMED',
  'GAP_REPORTED',
  'ALTERNATIVE_CONFIRMATION',
]);

function actorOf(e: AuditEvent): { actor: ProofActor; source: ProofAuditEntry['source'] } {
  if (e.type === 'CUSTOMER_CONFIRMED' || e.type === 'GAP_REPORTED') {
    return { actor: { kind: 'customer', accountId: null }, source: 'Customer' };
  }
  if (e.actor === SYSTEM_ACTOR) {
    return { actor: { kind: 'engine', accountId: null }, source: 'Kept engine' };
  }
  return { actor: { kind: 'person', accountId: e.actor }, source: 'Person' };
}

function describeEvent(
  e: AuditEvent,
  fmt: (d: DateOnly) => string,
): { title: string; detail: string | null } {
  const before = record(e.beforeJson);
  const after = record(e.afterJson);
  switch (e.type) {
    case 'COMMITMENT_CREATED':
      return { title: 'Commitment recorded', detail: null };
    case 'IMPORT_COMMITTED':
      return { title: 'Imported from a CSV file as a draft', detail: null };
    case 'DISCOVERY_APPROVED':
      return { title: 'Recorded from a Jira issue Kept suggested', detail: null };
    case 'COMMITMENT_ACTIVATED':
      return { title: 'Activated', detail: null };
    case 'COMMITMENT_UPDATED': {
      const was = text(before['ownerAccountId']);
      const now = text(after['ownerAccountId']);
      return was !== null && now !== null && was !== now
        ? { title: 'Owner changed', detail: null }
        : { title: 'Details edited', detail: null };
    }
    case 'COMMITMENT_RENEGOTIATED': {
      const from = text(before['dueDate']);
      const to = text(after['dueDate']);
      // A commercial edit that left the date alone (a price change, say) must not read as a date move.
      return from !== null && to !== null
        ? {
            title: 'Contract date renegotiated',
            detail: `${fmt(from as DateOnly)} to ${fmt(to as DateOnly)}`,
          }
        : { title: 'Commitment terms changed', detail: null };
    }
    case 'COMMITMENT_WAIVED':
      return { title: 'Waived', detail: null };
    case 'LINK_ADDED':
      return {
        title: `Linked ${text(after['issueKey']) ?? 'Jira work'} (${after['role'] === 'SUPPORTING' ? 'supporting' : 'primary'})`,
        detail: null,
      };
    case 'LINK_REMOVED':
      return { title: `Unlinked ${text(before['issueKey']) ?? 'Jira work'}`, detail: null };
    case 'LINK_ISSUE_DELETED':
      return { title: 'Linked Jira work was deleted in Jira', detail: null };
    case 'RISK_STATUS_CHANGED': {
      const from = word(before['status']);
      const to = word(after['status']);
      if (to === null) return { title: 'Risk changed', detail: null };
      return before['status'] === 'UNKNOWN' || from === null
        ? { title: `Evaluated: ${to}`, detail: null }
        : { title: 'Risk changed', detail: `${from} to ${to}` };
    }
    case 'DELIVERY_DETECTED':
      return {
        title: 'Delivery detected in Jira',
        detail: 'All linked primary work is done in Jira. This is not customer acceptance.',
      };
    case 'DELIVERY_REVOKED':
      return { title: 'Delivery withdrawn', detail: null };
    case 'ACCEPTANCE_REQUESTED':
      return { title: 'Acceptance requested from the customer', detail: null };
    case 'ACCEPTANCE_REQUEST_FAILED':
      return { title: 'Acceptance request could not be created', detail: null };
    case 'CUSTOMER_CONFIRMED':
      return { title: 'Customer confirmed delivery', detail: null };
    case 'GAP_REPORTED':
      return { title: 'Customer reported a gap', detail: null };
    case 'ALTERNATIVE_CONFIRMATION':
      return { title: 'Delivery confirmed by an alternative process', detail: null };
    default:
      return { title: 'Recorded', detail: null };
  }
}

// ---- Jira evidence ------------------------------------------------------------------------------

function issueRows(
  links: readonly CommitmentLink[],
  facts: DeliveryFacts | null,
  evidence: readonly IssueEvidence[] | null,
): ProofIssue[] {
  const factBy = new Map<string, LinkedIssueFact>(
    facts?.outcome === 'AVAILABLE' ? facts.issues.map((i) => [i.issueId, i]) : [],
  );
  const evidenceBy = new Map<string, IssueEvidence>((evidence ?? []).map((e) => [e.issueId, e]));
  return [...links]
    .sort((a, b) => a.issueKey.localeCompare(b.issueKey))
    .map((l): ProofIssue => {
      const f = factBy.get(l.issueId);
      const ev = evidenceBy.get(l.issueId);
      const factOk = f?.availability === 'OK' ? f : null;
      const evOk = ev?.read === 'OK' ? ev : null;
      const denied =
        (f?.availability === 'UNAVAILABLE' &&
          (f.reason === 'PERMISSION_DENIED' || f.reason === 'NOT_FOUND')) ||
        ev?.read === 'NOT_ACCESSIBLE';
      const availability: ProofIssue['availability'] =
        factOk !== null || evOk !== null ? 'OK' : denied ? 'NOT_ACCESSIBLE' : 'FAILED';
      return {
        issueKey: l.issueKey,
        role: l.role,
        availability,
        jiraStatus: factOk === null ? null : (factOk.statusName ?? (factOk.isDone ? 'Done' : null)),
        resolvedOn: factOk?.resolutionDate ?? null,
        assigned: evOk?.assigned ?? null,
        lastUpdated: evOk?.updatedOn ?? null,
        fixVersions:
          factOk !== null
            ? factOk.fixVersions.map((v) => ({
                name: v.name,
                released: v.released,
                releaseDate: v.releaseDate,
              }))
            : (evOk?.fixVersions.map((v) => ({
                name: v.name,
                released: v.released,
                releaseDate: null,
              })) ?? []),
      };
    });
}

/**
 * READ ONLY. Builds the Proof Pack of one active, delivered, fulfilled or waived commitment. It
 * saves nothing, sends nothing and is the same for every role.
 */
export async function getProofPack(
  deps: Deps,
  _caller: Caller,
  id: string,
): Promise<Result<ProofPack>> {
  const commitment = await deps.commitments.getById(id);
  if (commitment === null) return err(notFound('Commitment'));
  if (commitment.lifecycleState === 'DRAFT') {
    return err(validationError('id', 'A Proof Pack is available once the commitment is active.'));
  }
  const today = deps.clock.today();
  const [display, config, loaded] = await Promise.all([
    getDisplaySettings(deps),
    loadForecastConfig(deps),
    loadOne(deps, commitment),
  ]);
  const tz = display.timeZone;
  const sections: ProofSection[] = [];

  // Forecast (an estimate) and delivery (a Jira fact), kept apart.
  const latest = loaded.latest;
  const drift = await getForecastDrift(deps, _caller, id);
  const driftView = drift.ok ? drift.value : null;
  const slack = latest?.slackDays ?? null;
  const delta =
    latest === null || slack === null || latest.status === 'DELIVERED'
      ? null
      : slackText({
          status: latest.status,
          slackDays: slack,
          dueDate: commitment.dueDate,
          today,
          riskMarginDays: config.riskMarginDays,
        }).words;
  const delivered =
    (commitment.lifecycleState === 'DELIVERED_PENDING_ACCEPTANCE' ||
      commitment.lifecycleState === 'FULFILLED') &&
    latest?.status === 'DELIVERED'
      ? deliveredOn(loaded)
      : null;
  sections.push({
    key: 'FORECAST',
    label: 'Delivery forecast',
    state: latest === null ? 'UNAVAILABLE' : 'AVAILABLE',
    note: latest === null ? 'This promise has not been evaluated yet.' : null,
  });
  sections.push({ key: 'DRIFT', label: 'Forecast drift', state: 'AVAILABLE', note: null });

  // Jira evidence: two reads, either may fail on its own.
  const links = loaded.links;
  let facts: DeliveryFacts | null = null;
  let evidence: readonly IssueEvidence[] | null = null;
  if (links.length > 0) {
    [facts, evidence] = await Promise.all([
      deps.facts.read(links).catch((): null => {
        deps.logger.error('proofpack.facts_failed', {});
        return null;
      }),
      deps.evidence.read(links).catch((): null => {
        deps.logger.error('proofpack.evidence_failed', {});
        return null;
      }),
    ]);
  }
  const evidenceRead = links.length === 0 || (facts?.outcome === 'AVAILABLE' && evidence !== null);
  const quality = evidence === null ? null : assessEvidence(evidence, today);
  const unavailableNote = evidenceRead
    ? null
    : 'Jira could not be read in full when this report was made. Blank Jira fields were not read; they are not empty in Jira.';
  sections.push({
    key: 'EVIDENCE',
    label: 'Jira delivery evidence',
    state: evidenceRead ? 'AVAILABLE' : 'UNAVAILABLE',
    note: unavailableNote,
  });

  // Customer acceptance: only a stored decision.
  let acceptance: ProofPack['acceptance'] = {
    label: 'Not requested',
    decidedOn: null,
    note: 'No customer decision is stored.',
  };
  try {
    const row = await deps.acceptances.getByCommitmentCycle(
      commitment.id,
      commitment.deliveryCycle,
    );
    const hold = await readGapHold(deps, commitment);
    if (hold !== null) {
      // The customer reported a gap and Kept waits for the work to be delivered again (ADR 0022).
      acceptance = {
        label: 'Gap reported',
        decidedOn: dayOf(hold.gapReportedAt, tz),
        note: 'The customer reported a gap. The promise is not fulfilled and stays open until the work is delivered again.',
      };
    } else if (row !== null) {
      const label = ACCEPTANCE[row.state] ?? 'Not requested';
      const decided = row.state === 'CONFIRMED' || row.state === 'GAP_REPORTED';
      acceptance = {
        label,
        decidedOn: decided && row.decidedAt !== null ? dayOf(row.decidedAt, tz) : null,
        note:
          label === 'Accepted'
            ? 'The customer confirmed the delivery.'
            : label === 'Gap reported'
              ? 'The customer reported a gap. The promise is not fulfilled.'
              : label === 'Awaiting response'
                ? 'The customer has not responded yet.'
                : 'No customer decision is stored.',
      };
    }
    sections.push({
      key: 'ACCEPTANCE',
      label: 'Customer acceptance',
      state: 'AVAILABLE',
      note: null,
    });
  } catch {
    deps.logger.error('proofpack.acceptance_failed', {});
    sections.push({
      key: 'ACCEPTANCE',
      label: 'Customer acceptance',
      state: 'UNAVAILABLE',
      note: 'Customer acceptance could not be read.',
    });
  }

  // Audit history: allow-listed types and fixed wording, never the stored payloads.
  let entries: ProofAuditEntry[] = [];
  let truncated = false;
  const renegotiations: ProofPack['promise']['renegotiations'][number][] = [];
  try {
    const [stored, pending] = await Promise.all([
      deps.audit.listByCommitment(commitment.id, AUDIT_LIMIT),
      deps.commitments.getPendingAudit(commitment.id),
    ]);
    const events =
      pending !== null && !stored.some((e) => e.id === pending.id) ? [...stored, pending] : stored;
    truncated = stored.length >= AUDIT_LIMIT;
    const ordered = [...events].sort(
      (a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id),
    );
    entries = ordered
      .filter((e) => SHOWN.has(e.type))
      .map((e): ProofAuditEntry => {
        const { actor, source } = actorOf(e);
        const what = describeEvent(e, formatDate);
        return { at: e.at, atDay: dayOf(e.at, tz), ...what, actor, source };
      });
    for (const e of ordered) {
      if (e.type !== 'COMMITMENT_RENEGOTIATED') continue;
      const from = text(record(e.beforeJson)['dueDate']);
      const to = text(record(e.afterJson)['dueDate']);
      if (from !== null && to !== null) {
        renegotiations.push({
          atDay: dayOf(e.at, tz),
          from: from as DateOnly,
          to: to as DateOnly,
          actor: actorOf(e).actor,
        });
      }
    }
    sections.push({ key: 'AUDIT', label: 'Audit history', state: 'AVAILABLE', note: null });
  } catch {
    deps.logger.error('proofpack.audit_failed', {});
    sections.push({
      key: 'AUDIT',
      label: 'Audit history',
      state: 'UNAVAILABLE',
      note: 'The audit history could not be read.',
    });
  }

  const baseline = driftView?.baseline ?? null;
  return ok({
    generatedOn: today,
    generatedAt: deps.clock.now(),
    status: sections.every((s) => s.state === 'AVAILABLE') ? 'COMPLETE' : 'INCOMPLETE',
    sections,
    promise: {
      id: commitment.id,
      reference: commitmentReference(commitment.id, commitment.reference),
      customerName: commitment.customerName,
      title: commitment.title,
      description: commitment.description,
      contractDate: commitment.dueDate,
      graceDays: commitment.graceDays,
      originalContractDate: renegotiations[0]?.from ?? commitment.dueDate,
      renegotiations,
      ownerAccountId: commitment.ownerAccountId,
      lifecycle: lifecycleDisplay(commitment.lifecycleState).label,
      lifecycleState: commitment.lifecycleState,
    },
    forecast: {
      evaluated: latest !== null,
      risk: latest === null ? null : riskDisplay(latest.status).label,
      forecastDate:
        latest === null || latest.status === 'DELIVERED' || latest.status === 'UNKNOWN'
          ? null
          : latest.forecastDate,
      slackDays: latest?.status === 'DELIVERED' ? null : (latest?.slackDays ?? null),
      promiseDelta: delta,
      lastEvaluatedOn: latest === null ? null : dayOf(latest.computedAt, tz),
      original:
        baseline === null
          ? null
          : { forecastDate: baseline.forecastDate, evaluatedOn: baseline.evaluatedOn },
    },
    delivery:
      delivered === null
        ? {
            state: 'NOT_DELIVERED',
            jiraWorkResolvedOn: null,
            note: 'No delivery has been detected in Jira.',
          }
        : {
            state: 'JIRA_WORK_RESOLVED',
            jiraWorkResolvedOn: delivered,
            note: 'The linked work was resolved in Jira on this date. This is not customer acceptance.',
          },
    acceptance,
    evidence: {
      read: evidenceRead,
      readOn: today,
      unavailableNote,
      issues: issueRows(links, facts, evidence),
      headline: quality?.headline ?? null,
      flags: (quality?.flags ?? []).map((f) => ({
        issueKey: f.issueKey,
        title: f.title,
        value: f.value,
      })),
    },
    drift: driftView,
    audit: { entries, truncated },
    notices: NOTICES,
  });
}
