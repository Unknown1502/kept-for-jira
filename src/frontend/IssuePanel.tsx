import { events, router } from '@forge/bridge';
import {
  Box,
  Button,
  Heading,
  Inline,
  Label,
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
  SimulatedCommitment,
  SimulationResult,
} from '../application/issue-context';
import { callApi } from './api';
import {
  clampDelay,
  dateLabel,
  delayLabel,
  evidenceNote,
  hiddenCount,
  hostIssueBanner,
  MAX_SLIDER_DAYS,
  moreHint,
  nextActionText,
  OPEN_FAILED,
  openCommitmentTarget,
  panelHeading,
  SHOW_LESS,
  SHOW_MORE,
  SIMULATION_BANNER,
  simulationAnnouncement,
  slackChangeLabel,
  statusChangeLabel,
  visibleRows,
} from './issue-view-model';
import { surface } from './layout';
import { ErrorBanner, Loading, SlackValue, StatusBadge, StatusLozenge } from './parts';
import { DeltaTrack } from './PromiseDelta';
import { riskDisplay } from '../application/presentation/status';
import { retainedNotice } from './view-model';

const statusName = (s: string): string => riskDisplay(s).label;

function CommitmentRow({
  row,
  onOpen,
}: {
  row: IssueCommitmentRow;
  onOpen: (id: string) => void;
}): ReactNode {
  const note = evidenceNote(row.evidence);
  return (
    <Box xcss={surface} testId={`panel-row-${row.reference}`}>
      <Stack space="space.075">
        <Inline space="space.100" alignBlock="start" spread="space-between" shouldWrap>
          <Text weight="semibold" maxLines={2}>
            {row.customerName}
          </Text>
          <StatusBadge display={row.display.risk} />
        </Inline>
        <Button
          appearance="subtle"
          spacing="none"
          onClick={() => {
            onOpen(row.id);
          }}
        >
          {`${row.reference} ${row.title}`}
        </Button>
        <DeltaTrack geometry={row.display.mini} size="mini" />
        <Text size="small" color="color.text.subtle">
          {row.display.miniName}
        </Text>
        <Text>{row.display.promisedLine}</Text>
        <Inline space="space.200" shouldWrap>
          <Stack space="space.0">
            <Text size="small" color="color.text.subtle">
              Slack
            </Text>
            <SlackValue slack={row.display.slack} />
          </Stack>
          {row.arrText === undefined ? null : (
            <Stack space="space.0">
              <Text size="small" color="color.text.subtle">
                ARR
              </Text>
              <Text
                color={
                  row.arr === null || row.arr === undefined ? 'color.text.subtle' : 'color.text'
                }
              >
                {row.arrText}
              </Text>
            </Stack>
          )}
        </Inline>
        {row.display.consequence !== null ? (
          <Text size="small" color="color.text.subtle">
            {`If missed: ${row.display.consequence}`}
          </Text>
        ) : null}
        {note !== null ? <Text size="small">{note}</Text> : null}
        <Text size="small">{`Next: ${nextActionText(row.nextAction)}`}</Text>
      </Stack>
    </Box>
  );
}

function SimulatedRow({ c }: { c: SimulatedCommitment }): ReactNode {
  return (
    <Box xcss={surface}>
      <Stack space="space.075">
        <Text weight="semibold">{`${c.customerName} · ${c.reference}`}</Text>
        <Text size="small" color="color.text.subtle">
          {`Promised ${dateLabel(c.dueDate)}`}
        </Text>
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <StatusLozenge status={c.before.status} />
          <Text>→</Text>
          <StatusLozenge status={c.after.status} />
        </Inline>
        <Text>{statusChangeLabel(c.before.status, c.after.status, statusName)}</Text>
        <Text>
          {`Forecast ${dateLabel(c.before.forecastDate, 'none')} → ${dateLabel(c.after.forecastDate, 'none')}`}
        </Text>
        <Text>
          {`Slack ${c.before.slackDays === null ? 'unknown' : String(c.before.slackDays)} → ${c.after.slackDays === null ? 'unknown' : String(c.after.slackDays)} (${slackChangeLabel(c.slackChangeDays)})`}
        </Text>
        {c.arrText === undefined ? null : (
          <Text size="small" color="color.text.subtle">{`ARR ${c.arrText}`}</Text>
        )}
      </Stack>
    </Box>
  );
}

function SimulationPanel({ disabled }: { disabled: boolean }): ReactNode {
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
      <Heading size="small">What if this issue slips?</Heading>
      <Text size="small" color="color.text.subtle">
        Move this issue&apos;s delivery later and see which customer promises it would put at risk.
        Nothing is changed in Jira or in Kept.
      </Text>
      <Box>
        <Label labelFor="slip-delay">{`Delay: ${delayLabel(days)}`}</Label>
        <Range
          id="slip-delay"
          name="delay"
          min={0}
          max={MAX_SLIDER_DAYS}
          step={1}
          defaultValue={14}
          onChange={(v: number) => {
            setDays(clampDelay(v));
          }}
        />
      </Box>
      <Inline space="space.100" shouldWrap>
        <Button appearance="primary" isDisabled={busy || disabled} onClick={() => void run()}>
          {`Simulate ${delayLabel(days)}`}
        </Button>
        <Button isDisabled={busy || (result === null && error === null)} onClick={reset}>
          Reset
        </Button>
      </Inline>
      {busy ? <Loading label="Simulating" /> : null}
      {error === null ? null : <ErrorBanner error={error} />}

      {/* Polite live region: always mounted, so a result is announced when its text arrives. */}
      <Box role="status">
        {result === null ? null : (
          <Stack space="space.100">
            <SectionMessage title={SIMULATION_BANNER} appearance="warning">
              <Text>{simulationAnnouncement(result)}</Text>
            </SectionMessage>
          </Stack>
        )}
      </Box>
      {result === null ? null : (
        <Stack space="space.100">
          {result.currentDeliveryDate !== null && result.hypotheticalDeliveryDate !== null ? (
            <Text weight="semibold">
              {`Delivery of ${result.issueKey}: ${dateLabel(result.currentDeliveryDate)} → ${dateLabel(result.hypotheticalDeliveryDate)}`}
            </Text>
          ) : null}
          {result.commitments.map((c) => (
            <SimulatedRow key={c.id} c={c} />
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
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    // ARR arrives already formatted (editors only), so no currency lookup is needed here.
    const r = await callApi<IssueContextView>('getIssueContext');
    setLoading(false);
    if (r.ok) {
      setView(r.data);
      setError(null);
      setLoadedAt(new Date().toLocaleString('en-US'));
    } else {
      // Keep the last good view on screen (labelled) rather than blanking the panel.
      setError(r.error);
    }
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

  const open = (id: string): void => {
    setOpenFailed(false);
    router.navigate(openCommitmentTarget(id)).catch(() => {
      setOpenFailed(true);
    });
  };

  if (context === undefined) return <Loading label="Loading issue" />;
  if (!hasIssue) {
    return (
      <SectionMessage title="Open on a Jira issue" appearance="discovery">
        <Text>This panel shows customer commitments for the issue it is opened on.</Text>
      </SectionMessage>
    );
  }
  if (view === null) {
    return error !== null ? (
      <ErrorBanner error={error} onRetry={() => void load()} />
    ) : (
      <Loading label="Loading customer commitments" />
    );
  }

  const banner = hostIssueBanner(view.hostIssue);
  const count = view.commitments.length;
  const shown = visibleRows(view.commitments, expanded);
  const hidden = hiddenCount(count, expanded);

  return (
    <Stack space="space.200">
      <Stack space="space.075">
        <Inline space="space.100" alignBlock="center" spread="space-between" shouldWrap>
          <Heading size="small">Kept</Heading>
          {view.worst !== null ? <StatusBadge display={view.worst} legacy /> : null}
        </Inline>
        <Text weight="semibold">{panelHeading(count, view.issueKey)}</Text>
        <Text size="small" color="color.text.subtle">
          {`${view.summary} ${view.evaluated}`}
        </Text>
      </Stack>

      {error !== null ? (
        <SectionMessage appearance="warning" title="Could not refresh">
          <Stack space="space.100">
            <Text>{retainedNotice(loadedAt ?? 'earlier')}</Text>
            <Box>
              <Button onClick={() => void load()}>Try again</Button>
            </Box>
          </Stack>
        </SectionMessage>
      ) : null}
      {banner.kind === 'warning' ? (
        <SectionMessage appearance="warning">
          <Text>{banner.message}</Text>
        </SectionMessage>
      ) : null}
      {openFailed ? (
        <SectionMessage appearance="information">
          <Text>{OPEN_FAILED}</Text>
        </SectionMessage>
      ) : null}

      {count === 0 ? (
        <Text color="color.text.subtle">
          {view.closedCount > 0
            ? `${String(view.closedCount)} closed or draft commitment(s) are linked.`
            : 'Link a customer commitment to this issue in Kept to see it here.'}
        </Text>
      ) : (
        <Stack space="space.150">
          <Text size="small" color="color.text.subtle">
            Least slack first. Each promise is judged against its own contract date.
          </Text>
          {shown.map((row) => (
            <CommitmentRow key={row.id} row={row} onOpen={open} />
          ))}
          {count > shown.length || expanded ? (
            <Stack space="space.050">
              {hidden > 0 ? <Text size="small">{moreHint(hidden)}</Text> : null}
              <Box>
                <Button
                  onClick={() => {
                    setExpanded((e) => !e);
                  }}
                >
                  {expanded ? SHOW_LESS : SHOW_MORE}
                </Button>
              </Box>
            </Stack>
          ) : null}
          {view.commitmentsTruncated ? (
            <Text size="small" color="color.text.subtle">
              Only the first commitments are shown; open the Kept page for the rest.
            </Text>
          ) : null}
        </Stack>
      )}

      <SimulationPanel disabled={count === 0} />
      <Inline space="space.100" alignBlock="center">
        <Button isDisabled={loading} onClick={() => void load()}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </Button>
      </Inline>
    </Stack>
  );
}
