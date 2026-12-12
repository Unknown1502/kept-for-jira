import { events } from '@forge/bridge';
import {
  Box,
  Button,
  ButtonGroup,
  Heading,
  Inline,
  Range,
  SectionMessage,
  Stack,
  Text,
  useProductContext,
} from '@forge/react';
import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import type {
  IssueCommitmentRow,
  IssueContextView,
  SimulationResult,
} from '../application/issue-context';
import { callApi } from './api';
import {
  clampDelay,
  delayLabel,
  hostIssueBanner,
  MAX_SLIDER_DAYS,
  SIMULATION_BANNER,
  slackChangeLabel,
  slackLabel,
  statusChangeLabel,
} from './issue-view-model';
import { ErrorBanner, Loading, StatusLozenge } from './parts';
import { formatMoney, statusStyle } from './view-model';

const statusName = (s: string): string => statusStyle(s).label;

function CommitmentCard({
  row,
  currency,
}: {
  row: IssueCommitmentRow;
  currency: string;
}): ReactNode {
  return (
    <Box>
      <Stack space="space.050">
        <Inline space="space.100" alignBlock="center" spread="space-between">
          <Text weight="bold">
            {row.customerName} · {row.reference}
          </Text>
          <StatusLozenge status={row.status} />
        </Inline>
        <Text>{row.title}</Text>
        <Text>
          Promised {row.dueDate} · Forecast {row.forecastDate ?? 'none'} ·{' '}
          {slackLabel(row.slackDays)}
        </Text>
        {row.arr === undefined ? null : <Text>ARR {formatMoney(row.arr, currency)}</Text>}
        <Text>{row.explanation}</Text>
        {row.evidence === 'COMPLETE' ? null : (
          <Text>
            Evidence is {row.evidence === 'PARTIAL' ? 'partial' : 'unavailable'}: this is not a
            confirmed healthy status.
          </Text>
        )}
        <Text>Next: {nextActionText(row.nextAction)}</Text>
      </Stack>
    </Box>
  );
}

function nextActionText(action: string): string {
  const map: Readonly<Record<string, string>> = {
    NONE: 'nothing needed',
    MONITOR: 'keep an eye on it',
    REVIEW_PLAN_OR_RENEGOTIATE: 'review the plan or renegotiate the date',
    LINK_WORK_OR_RENEGOTIATE: 'link delivery work or renegotiate',
    RESOLVE_BREACH: 'resolve the breach with the customer',
    REQUEST_CUSTOMER_ACCEPTANCE: 'request customer acceptance',
    RESTORE_JIRA_ACCESS_OR_LINK: 'restore Jira access or fix the link',
    ADD_DATES_TO_LINKED_WORK: 'add dates to the linked work',
  };
  return map[action] ?? 'review';
}

function SimulationPanel({
  currency,
  disabled,
}: {
  currency: string;
  disabled: boolean;
}): ReactNode {
  const [days, setDays] = useState(14);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SimulationResult | null>(null);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);

  const run = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    // Only the delay is sent. The issue is taken from the platform context on the server.
    const r = await callApi<SimulationResult>('simulateSlip', { delayDays: days });
    setBusy(false);
    if (r.ok) setResult(r.data);
    else setError(r.error);
  };
  const reset = (): void => {
    setResult(null);
    setError(null);
    setDays(14);
  };

  return (
    <Stack space="space.100">
      <Heading size="small">What-if delivery slip</Heading>
      <Text>
        Move this issue's delivery later and see which customer promises it would put at risk.
        Nothing is changed in Jira or in Kept.
      </Text>
      <Text weight="bold">Delay: {delayLabel(days)}</Text>
      <Range
        name="delay"
        min={0}
        max={MAX_SLIDER_DAYS}
        step={1}
        defaultValue={14}
        onChange={(v: number) => {
          setDays(clampDelay(v));
        }}
      />
      <ButtonGroup>
        <Button appearance="primary" isDisabled={busy || disabled} onClick={() => void run()}>
          Simulate {delayLabel(days)}
        </Button>
        <Button isDisabled={busy || (result === null && error === null)} onClick={reset}>
          Reset
        </Button>
      </ButtonGroup>
      {busy ? <Loading label="Simulating" /> : null}
      {error === null ? null : <ErrorBanner error={error} />}
      {result === null ? null : (
        <Stack space="space.100">
          <SectionMessage title={SIMULATION_BANNER} appearance="warning">
            <Text>{result.explanation}</Text>
            {result.currentDeliveryDate === null ? null : (
              <Text>
                Delivery date: {result.currentDeliveryDate} →{' '}
                {result.hypotheticalDeliveryDate ?? '?'}
              </Text>
            )}
            {result.exposure === undefined ? null : (
              <Text>
                Exposed ARR: {formatMoney(result.exposure.beforeMinor, currency)} →{' '}
                {formatMoney(result.exposure.afterMinor, currency)} (
                {result.exposure.changeMinor >= 0 ? '+' : '-'}
                {formatMoney(Math.abs(result.exposure.changeMinor), currency)})
              </Text>
            )}
          </SectionMessage>
          {result.commitments.map((c) => (
            <Box key={c.id}>
              <Stack space="space.050">
                <Text weight="bold">
                  {c.customerName} · {c.reference} — promised {c.dueDate}
                </Text>
                <Inline space="space.100" alignBlock="center">
                  <StatusLozenge status={c.before.status} />
                  <Text>→</Text>
                  <StatusLozenge status={c.after.status} />
                  <Text>{statusChangeLabel(c.before.status, c.after.status, statusName)}</Text>
                </Inline>
                <Text>
                  Forecast {c.before.forecastDate ?? 'none'} → {c.after.forecastDate ?? 'none'} ·{' '}
                  {slackLabel(c.before.slackDays)} → {slackLabel(c.after.slackDays)} (
                  {slackChangeLabel(c.slackChangeDays)})
                </Text>
                {c.arr === undefined ? null : <Text>ARR {formatMoney(c.arr, currency)}</Text>}
                <Text>{c.after.explanation}</Text>
              </Stack>
            </Box>
          ))}
        </Stack>
      )}
    </Stack>
  );
}

/**
 * Jira issue-context panel. `useProductContext()` is `undefined` while Jira is still supplying the
 * context, so that state renders as LOADING, never as an empty commitment list. The data request
 * carries no issue identifier: the server reads the host issue from the platform context.
 */
function hasIssueKey(extension: Record<string, unknown>): boolean {
  const issue = extension['issue'];
  return (
    typeof issue === 'object' &&
    issue !== null &&
    typeof (issue as { key?: unknown }).key === 'string'
  );
}

export function IssuePanel(): ReactNode {
  const context = useProductContext();
  const [view, setView] = useState<IssueContextView | null>(null);
  const [currency, setCurrency] = useState('USD');
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [r, me] = await Promise.all([
      callApi<IssueContextView>('getIssueContext'),
      callApi<{ currency: string }>('whoAmI'),
    ]);
    setLoading(false);
    if (me.ok) setCurrency(me.data.currency);
    if (r.ok) setView(r.data);
    else setError(r.error);
  }, []);

  const hasIssue = context !== undefined && hasIssueKey(context.extension);

  useEffect(() => {
    if (hasIssue) void load();
  }, [hasIssue, load]);

  // Refresh when the issue changes in Jira (documented for issue-view modules; delay of seconds).
  useEffect(() => {
    if (!hasIssue) return undefined;
    let cancelled = false;
    let unsubscribe: (() => void) | null = null;
    events
      .on('JIRA_ISSUE_CHANGED', () => {
        void load();
      })
      .then((s) => {
        if (cancelled) {
          s.unsubscribe();
        } else {
          unsubscribe = () => {
            s.unsubscribe();
          };
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [hasIssue, load]);

  if (context === undefined) return <Loading label="Loading issue" />;
  if (!hasIssue) {
    return (
      <SectionMessage title="Open on a Jira issue" appearance="discovery">
        <Text>This panel shows customer commitments for the issue it is opened on.</Text>
      </SectionMessage>
    );
  }
  if (error !== null) return <ErrorBanner error={error} onRetry={() => void load()} />;
  if (view === null || loading) return <Loading label="Loading customer commitments" />;

  const banner = hostIssueBanner(view.hostIssue);
  return (
    <Stack space="space.200">
      {banner.kind === 'warning' ? (
        <SectionMessage appearance="warning">
          <Text>{banner.message}</Text>
        </SectionMessage>
      ) : null}
      {view.commitments.length === 0 ? (
        <Text>
          No open customer commitment depends on {view.issueKey}.
          {view.closedCount > 0
            ? ` ${String(view.closedCount)} closed or draft commitment(s) are linked.`
            : ''}
        </Text>
      ) : (
        <Stack space="space.150">
          <Inline space="space.100" alignBlock="center" spread="space-between">
            <Heading size="small">
              {String(view.commitments.length)} customer promise
              {view.commitments.length === 1 ? '' : 's'} depend on {view.issueKey}
            </Heading>
            {view.exposedArr === undefined ? null : (
              <Text>Exposed ARR {formatMoney(view.exposedArr, currency)}</Text>
            )}
          </Inline>
          <Text>Least slack first. Each promise is judged against its own contractual date.</Text>
          {view.commitments.map((row) => (
            <CommitmentCard key={row.id} row={row} currency={currency} />
          ))}
          {view.commitmentsTruncated ? (
            <Text>Only the first commitments are shown; open the Kept ledger for the rest.</Text>
          ) : null}
        </Stack>
      )}
      <SimulationPanel currency={currency} disabled={view.commitments.length === 0} />
      <Inline>
        <Button onClick={() => void load()}>Refresh</Button>
      </Inline>
    </Stack>
  );
}
