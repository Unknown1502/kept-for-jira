import { daysBetween } from '../../domain/shared/dates';
import type { DateOnly } from '../../domain/shared/dates';
import { ok } from '../../domain/shared/result';
import type { Result } from '../../domain/shared/result';
import { getDisplaySettings } from '../display-settings';
import type { Caller, Deps } from '../ports';
import { isEditor, loadForecastConfig } from '../support';
import { commitmentReference } from '../views';
import { miniDelta, miniDeltaName } from './delta';
import type { DeltaGeometry } from './delta';
import { formatDate, relativeDays, slackText } from './format';
import type { SlackText } from './format';
import { arrCell, deltaInputOf, loadPortfolio, previousForecast } from './portfolio';
import type { ArrCell, Loaded } from './portfolio';
import { acceptanceFor, jiraChipsOf, jiraStatusByKey } from './dimensions';
import type { JiraChip } from './dimensions';
import { lifecycleDisplay, riskDisplay } from './status';
import type { AcceptanceLabel, LifecycleDisplay, RiskDisplay } from './status';

export type RiskGroupStatus = 'BREACHED' | 'AT_RISK' | 'UNKNOWN' | 'UNPLANNED' | 'WATCH';

export interface RiskItem {
  readonly id: string;
  readonly reference: string;
  readonly title: string;
  readonly customerName: string;
  readonly ownerAccountId: string;
  readonly isSynthetic: boolean;
  readonly why: string;
  readonly dates: string;
  readonly mini: DeltaGeometry;
  readonly miniName: string;
  readonly slack: SlackText;
  readonly arr: ArrCell;
  /** The other three state dimensions, so every screen shows the same four. */
  readonly lifecycle: LifecycleDisplay;
  readonly acceptance: AcceptanceLabel;
  readonly jira: readonly JiraChip[];
  readonly action: {
    readonly label: string;
    readonly kind: 'renegotiate' | 'open-issue' | 'link-work' | 'preview-slip';
    readonly issueKey: string | null;
  };
}

export interface RiskGroup {
  readonly status: RiskGroupStatus;
  readonly display: RiskDisplay;
  readonly explanation: string;
  readonly empty: string;
  readonly items: readonly RiskItem[];
}

export interface RiskQueueView {
  readonly canEdit: boolean;
  /** How many commitments exist at all, so an empty queue on a new install is not read as "all clear". */
  readonly tracked: number;
  readonly groups: readonly RiskGroup[];
  /** Editors only (the key is absent otherwise): each recorded value on one scale. Never summed. */
  readonly arr?:
    | readonly {
        readonly reference: string;
        readonly customerName: string;
        readonly text: string;
        readonly scalePct: number;
        readonly note: string;
        readonly token: string;
      }[]
    | null;
  readonly arrNote: string | null;
  readonly forecastChanges: readonly {
    readonly reference: string;
    readonly customerName: string;
    readonly before: string;
    readonly after: string;
    readonly now: string;
  }[];
  readonly upcoming: readonly {
    readonly reference: string;
    readonly customerName: string;
    readonly date: string;
    readonly relative: string;
    readonly risk: RiskDisplay;
  }[];
}

/** Group wording; the margin and the unplanned window are the configured ones, not constants. */
const groupsFor = (
  margin: number,
  window: number,
): readonly {
  status: RiskGroupStatus;
  explanation: string;
  why: string;
  empty: string;
}[] => [
  {
    status: 'BREACHED',
    explanation: 'Contract date passed and work not delivered',
    why: 'The contract date passed and the linked work is not delivered.',
    empty: 'No promise is past its date.',
  },
  {
    status: 'AT_RISK',
    explanation: 'Forecast is after the contract date',
    why: 'The forecast is after the contract date.',
    empty: 'No forecast is after its contract date.',
  },
  {
    status: 'UNKNOWN',
    explanation: 'Kept could not evaluate. Never shown as healthy',
    why: 'Kept could not read the linked work.',
    empty: 'Every evaluation ran.',
  },
  {
    status: 'UNPLANNED',
    explanation: 'No linked Jira work',
    why: `No Jira work is linked and the contract date is within ${String(window)} days.`,
    empty: 'Every promise due soon has linked work.',
  },
  {
    status: 'WATCH',
    explanation: `Slack under the ${String(margin)}-day risk margin`,
    why: `Slack is under the ${String(margin)}-day risk margin.`,
    empty: 'Nothing is under the margin.',
  },
];

function actionFor(status: RiskGroupStatus, l: Loaded): RiskItem['action'] {
  const key = l.links.find((x) => x.role === 'PRIMARY')?.issueKey ?? l.links[0]?.issueKey ?? null;
  switch (status) {
    case 'BREACHED':
      return { label: 'Renegotiate', kind: 'renegotiate', issueKey: null };
    case 'AT_RISK':
      return key === null
        ? { label: 'Renegotiate', kind: 'renegotiate', issueKey: null }
        : { label: `Open ${key} context`, kind: 'open-issue', issueKey: key };
    case 'UNKNOWN':
    case 'UNPLANNED':
      return { label: 'Link Jira work', kind: 'link-work', issueKey: null };
    case 'WATCH':
      return key === null
        ? { label: 'Link Jira work', kind: 'link-work', issueKey: null }
        : { label: 'Preview a slip', kind: 'preview-slip', issueKey: key };
  }
}

/**
 * The Risk page: promises that need someone to act, worst first, each with why it is there and one
 * next action. Recorded ARR is listed per commitment for editors; there is no exposure total.
 */
export async function getRiskQueue(deps: Deps, caller: Caller): Promise<Result<RiskQueueView>> {
  const [editor, display, config, portfolio] = await Promise.all([
    isEditor(deps, caller),
    getDisplaySettings(deps),
    loadForecastConfig(deps),
    loadPortfolio(deps),
  ]);
  const dayFor = (_l: Loaded): DateOnly => deps.clock.today();
  const active = portfolio.items.filter((l) => l.commitment.lifecycleState === 'ACTIVE');
  const statusByKey = await jiraStatusByKey(
    deps,
    active.flatMap((l) => l.links),
  );
  const acceptances = new Map(
    await Promise.all(
      active.map(async (l): Promise<[string, AcceptanceLabel]> => [
        l.commitment.id,
        await acceptanceFor(deps, l.commitment),
      ]),
    ),
  );

  const groups: RiskGroup[] = groupsFor(config.riskMarginDays, config.unplannedWindowDays).map(
    (g) => {
      const members = active
        .filter((l) => (l.latest?.status ?? 'UNKNOWN') === g.status)
        .sort(
          (a, b) =>
            (a.latest?.slackDays ?? -1e9) - (b.latest?.slackDays ?? -1e9) ||
            a.commitment.dueDate.localeCompare(b.commitment.dueDate),
        );
      return {
        status: g.status,
        display: riskDisplay(g.status),
        explanation: g.explanation,
        empty: g.empty,
        items: members.map((l): RiskItem => {
          const c = l.commitment;
          const input = deltaInputOf(l, dayFor(l));
          const mini = miniDelta(input);
          const forecast = l.latest?.forecastDate ?? null;
          return {
            id: c.id,
            reference: commitmentReference(c.id, c.reference),
            title: c.title,
            customerName: c.customerName,
            ownerAccountId: c.ownerAccountId,
            isSynthetic: c.isSynthetic,
            why:
              g.status === 'UNKNOWN' && l.latest?.errorDetail
                ? `Kept could not read the linked work: ${l.latest.errorDetail}`
                : g.why,
            dates: `${formatDate(c.dueDate)} → ${forecast === null || g.status === 'UNKNOWN' ? 'No forecast' : formatDate(forecast)}`,
            mini,
            miniName: miniDeltaName(input, mini),
            slack: slackText({
              status: g.status,
              slackDays: l.latest?.slackDays ?? null,
              dueDate: c.dueDate,
              today: dayFor(l),
              riskMarginDays: config.riskMarginDays,
            }),
            arr: arrCell(c, editor, display.currency),
            lifecycle: lifecycleDisplay(c.lifecycleState),
            acceptance: acceptances.get(c.id) ?? 'Not requested',
            jira: jiraChipsOf(l.links, statusByKey),
            action: actionFor(g.status, l),
          };
        }),
      };
    },
  );

  const queued = groups.flatMap((g) => g.items.map((i) => ({ item: i, status: g.status })));
  const recorded = queued.filter((q) => q.item.arr.kind === 'value');
  const max = Math.max(
    1,
    ...recorded.map((q) => (q.item.arr.kind === 'value' ? q.item.arr.minor : 0)),
  );
  const arr = recorded
    .sort(
      (a, b) =>
        (b.item.arr.kind === 'value' ? b.item.arr.minor : 0) -
        (a.item.arr.kind === 'value' ? a.item.arr.minor : 0),
    )
    .map((q) => ({
      reference: q.item.reference,
      customerName: q.item.customerName,
      text: q.item.arr.text,
      scalePct: q.item.arr.kind === 'value' ? Math.round((q.item.arr.minor / max) * 100) : 0,
      note: `${q.item.reference} · ${riskDisplay(q.status).label}${q.status === 'AT_RISK' || q.status === 'BREACHED' ? ' · exposed' : ''}`,
      token: riskDisplay(q.status).iconToken,
    }));
  const missingArr = queued
    .filter((q) => q.item.arr.kind === 'not-in-source' || q.item.arr.kind === 'not-set')
    .map((q) => q.item.reference);

  const forecastChanges = active
    .map((l) => ({ l, prev: previousForecast(l.history) }))
    .filter(
      (x) =>
        x.prev !== null &&
        x.l.latest?.forecastDate !== null &&
        x.l.latest?.forecastDate !== undefined,
    )
    .map(({ l, prev }) => {
      const st = slackText({
        status: l.latest?.status ?? 'UNKNOWN',
        slackDays: l.latest?.slackDays ?? null,
        dueDate: l.commitment.dueDate,
        today: dayFor(l),
        riskMarginDays: config.riskMarginDays,
      });
      return {
        reference: commitmentReference(l.commitment.id, l.commitment.reference),
        customerName: l.commitment.customerName,
        before: formatDate(prev as NonNullable<typeof prev>),
        after: formatDate(l.latest?.forecastDate as NonNullable<typeof prev>),
        now: `Now ${riskDisplay(l.latest?.status ?? 'UNKNOWN').label}, ${st.figure}`,
      };
    });

  const upcoming = active
    .filter((l) => {
      const d = daysBetween(dayFor(l), l.commitment.dueDate);
      return d >= 0 && d <= 90;
    })
    .sort((a, b) => a.commitment.dueDate.localeCompare(b.commitment.dueDate))
    .map((l) => ({
      reference: commitmentReference(l.commitment.id, l.commitment.reference),
      customerName: l.commitment.customerName,
      date: formatDate(l.commitment.dueDate),
      relative: relativeDays(l.commitment.dueDate, dayFor(l)),
      risk: riskDisplay(l.latest?.status ?? 'UNKNOWN'),
    }));

  return ok({
    canEdit: editor,
    tracked: portfolio.items.length,
    groups,
    // Non-editor items carry only restricted cells, so `recorded` is empty for them anyway;
    // the key itself is still omitted rather than sent empty or null.
    ...(editor ? { arr } : {}),
    arrNote: editor
      ? `Each recorded value on one scale. Kept does not add them into an exposure total.${missingArr.length === 0 ? '' : ` ${missingArr.join(', ')} ${missingArr.length === 1 ? 'has' : 'have'} no ARR recorded and ${missingArr.length === 1 ? 'is' : 'are'} not listed.`}`
      : null,
    forecastChanges,
    upcoming,
  });
}
