import {
  Box,
  Button,
  DynamicTable,
  EmptyState,
  Heading,
  Inline,
  Spinner,
  Stack,
  Text,
  xcss,
} from '@forge/react';
import type { ReactNode } from 'react';

import type { RiskGroup, RiskItem, RiskQueueView } from '../application/presentation/risk-view';
import { callApi } from './api';
import { fullWidth, surface } from './layout';
import {
  ArrValue,
  DemoScenarioTag,
  ErrorBanner,
  JiraIssueLink,
  Loading,
  SlackValue,
  StatusBadge,
} from './parts';
import { DeltaTrack } from './PromiseDelta';
import { useRemote } from './use-remote';
import { retainedNotice } from './view-model';
import { SectionMessage } from '@forge/react';

/** What the Risk page's per-item action does here (the server decides which one is offered). */
function actionTarget(kind: RiskItem['action']['kind']): 'detail' | 'jira' {
  return kind === 'open-issue' || kind === 'preview-slip' ? 'jira' : 'detail';
}

function Item({
  item,
  showArr,
  onOpen,
}: {
  item: RiskItem;
  showArr: boolean;
  onOpen: (id: string) => void;
}): ReactNode {
  const target = actionTarget(item.action.kind);
  return (
    <Box xcss={surface} testId={`risk-item-${item.reference}`}>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center" spread="space-between" shouldWrap>
          <Button
            appearance="subtle"
            spacing="none"
            onClick={() => {
              onOpen(item.id);
            }}
          >
            {`${item.reference} ${item.title}`}
          </Button>
          <SlackValue slack={item.slack} />
        </Inline>
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Text color="color.text.subtle">{item.customerName}</Text>
          {item.isSynthetic ? <DemoScenarioTag /> : null}
          {showArr ? <ArrValue cell={item.arr} /> : null}
        </Inline>
        <Text>{item.why}</Text>
        <DeltaTrack geometry={item.mini} size="mini" />
        <Text size="small" color="color.text.subtle">
          {item.dates}
        </Text>
        <Inline space="space.100" alignBlock="center" shouldWrap>
          {target === 'jira' && item.action.issueKey !== null ? (
            <>
              <Text size="small" color="color.text.subtle">
                {item.action.kind === 'preview-slip'
                  ? 'Preview a slip in the Kept panel on'
                  : 'Recommended: open'}
              </Text>
              <JiraIssueLink issueKey={item.action.issueKey} />
            </>
          ) : (
            <Button
              onClick={() => {
                onOpen(item.id);
              }}
            >
              {item.action.label}
            </Button>
          )}
        </Inline>
      </Stack>
    </Box>
  );
}

function Group({
  group,
  showArr,
  onOpen,
}: {
  group: RiskGroup;
  showArr: boolean;
  onOpen: (id: string) => void;
}): ReactNode {
  return (
    <Stack space="space.100">
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <StatusBadge display={group.display} />
        <Heading size="small">{`${group.display.label} (${String(group.items.length)})`}</Heading>
      </Inline>
      <Text size="small" color="color.text.subtle">
        {group.explanation}
      </Text>
      {group.items.length === 0 ? (
        <Text color="color.text.subtle">{group.empty}</Text>
      ) : (
        <Stack space="space.150">
          {group.items.map((i) => (
            <Item key={i.id} item={i} showArr={showArr} onOpen={onOpen} />
          ))}
        </Stack>
      )}
    </Stack>
  );
}

const bar = (pct: number, token: string): ReturnType<typeof xcss> =>
  xcss({
    width: `${String(Math.max(1, Math.min(100, pct)))}%`,
    height: '8px',
    backgroundColor: token,
    borderRadius: 'border.radius',
  });

/** The queue of promises that need someone to act. There is no exposure total anywhere on it. */
export function RiskView({ onOpen }: { onOpen: (id: string) => void }): ReactNode {
  const remote = useRemote<RiskQueueView>(() => callApi<RiskQueueView>('getRiskQueue'), 'risk');
  const view = remote.data;
  if (view === null) {
    return (
      <Stack space="space.200">
        <Heading size="large">Risk</Heading>
        {remote.error !== null ? (
          <ErrorBanner error={remote.error} onRetry={remote.reload} />
        ) : (
          <Loading label="Loading the risk queue" />
        )}
      </Stack>
    );
  }
  const total = view.groups.reduce((n, g) => n + g.items.length, 0);
  const arrRows = view.arr ?? [];

  return (
    <Stack space="space.250">
      <Inline space="space.200" alignBlock="start" spread="space-between" shouldWrap>
        <Stack space="space.050">
          <Heading size="large">Risk</Heading>
          <Text color="color.text.subtle">
            Promises that need someone to act, worst first, with the next step for each.
          </Text>
        </Stack>
        <Inline space="space.100" alignBlock="center">
          <Button isDisabled={remote.loading} onClick={remote.reload}>
            Refresh
          </Button>
          {remote.loading ? <Spinner size="small" label="Refreshing" /> : null}
        </Inline>
      </Inline>

      {remote.error !== null ? (
        <SectionMessage appearance="warning" title="Could not refresh">
          <Text>{retainedNotice(remote.loadedAt ?? 'earlier')}</Text>
        </SectionMessage>
      ) : null}

      <Box role="status">
        <Text color="color.text.subtle">
          {total === 0
            ? 'Nothing needs attention right now.'
            : `${String(total)} ${total === 1 ? 'promise needs' : 'promises need'} attention.`}
        </Text>
      </Box>

      {view.groups.map((g) => (
        <Group key={g.status} group={g} showArr={view.canEdit} onOpen={onOpen} />
      ))}

      <Stack space="space.100">
        <Heading size="small">Forecast changes</Heading>
        {view.forecastChanges.length === 0 ? (
          <Text color="color.text.subtle">No forecast has moved since the last evaluation.</Text>
        ) : (
          <DynamicTable
            caption="Forecast changes"
            isFixedSize
            head={{
              cells: [
                { key: 'ref', content: 'Commitment', width: 30 },
                { key: 'move', content: 'Forecast', width: 40 },
                { key: 'now', content: 'Now', width: 30 },
              ],
            }}
            rows={view.forecastChanges.map((f) => ({
              key: f.reference,
              cells: [
                {
                  key: 'ref',
                  content: (
                    <Stack space="space.0">
                      <Text weight="semibold">{f.reference}</Text>
                      <Text size="small" color="color.text.subtle">
                        {f.customerName}
                      </Text>
                    </Stack>
                  ),
                },
                { key: 'move', content: <Text>{`${f.before} → ${f.after}`}</Text> },
                { key: 'now', content: <Text>{f.now}</Text> },
              ],
            }))}
          />
        )}
      </Stack>

      <Stack space="space.100">
        <Heading size="small">Contract dates in the next 90 days</Heading>
        {view.upcoming.length === 0 ? (
          <EmptyState
            header="No contract date in the next 90 days"
            description="Open promises with a contract date within 90 days appear here."
          />
        ) : (
          <DynamicTable
            caption="Contract dates in the next 90 days"
            isFixedSize
            head={{
              cells: [
                { key: 'ref', content: 'Commitment', width: 30 },
                { key: 'date', content: 'Contract date', width: 35 },
                { key: 'status', content: 'Status', width: 35 },
              ],
            }}
            rows={view.upcoming.map((u) => ({
              key: u.reference,
              cells: [
                {
                  key: 'ref',
                  content: (
                    <Stack space="space.0">
                      <Text weight="semibold">{u.reference}</Text>
                      <Text size="small" color="color.text.subtle">
                        {u.customerName}
                      </Text>
                    </Stack>
                  ),
                },
                { key: 'date', content: <Text>{`${u.date}, ${u.relative}`}</Text> },
                { key: 'status', content: <StatusBadge display={u.risk} /> },
              ],
            }))}
          />
        )}
      </Stack>

      {view.canEdit ? (
        <Stack space="space.100">
          <Heading size="small">ARR of the commitments in this queue</Heading>
          {view.arrNote !== null ? (
            <Text size="small" color="color.text.subtle">
              {view.arrNote}
            </Text>
          ) : null}
          {arrRows.length === 0 ? (
            <Text color="color.text.subtle">No ARR is recorded for these commitments.</Text>
          ) : (
            <Stack space="space.100">
              {arrRows.map((a) => (
                <Stack key={a.reference} space="space.050">
                  <Inline space="space.100" spread="space-between" shouldWrap>
                    <Text>{`${a.customerName}, ${a.note}`}</Text>
                    <Text weight="semibold">{a.text}</Text>
                  </Inline>
                  <Box xcss={fullWidth} role="presentation">
                    <Box xcss={bar(a.scalePct, a.token)} />
                  </Box>
                </Stack>
              ))}
            </Stack>
          )}
        </Stack>
      ) : null}
    </Stack>
  );
}
