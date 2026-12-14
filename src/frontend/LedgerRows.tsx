import { Box, Button, DynamicTable, Inline, Stack, Text, xcss } from '@forge/react';
import type { ReactNode } from 'react';

import type { LedgerRow, LedgerView as LedgerModel } from '../application/presentation/ledger-view';
import { monthHeader } from './delta-view';
import type { LabelPiece } from './delta-view';
import { fullWidth, onlyMedium, onlyNarrow, onlyWide, surface } from './layout';
import {
  ArrValue,
  DemoScenarioTag,
  JiraIssueLink,
  LifecycleBadge,
  SlackValue,
  StatusBadge,
} from './parts';
import { DeltaTrack } from './PromiseDelta';

interface RowProps {
  readonly onOpen: (id: string) => void;
}

/** "C-101 Title" as one link-style button: its name says which commitment it opens. */
function OpenLink({ row, onOpen }: { row: LedgerRow } & RowProps): ReactNode {
  return (
    <Button
      appearance="subtle"
      spacing="none"
      onClick={() => {
        onOpen(row.id);
      }}
    >
      {`${row.reference} ${row.title}`}
    </Button>
  );
}

/** Risk while Active, lifecycle otherwise: one status per row, glyph + word + colour. */
function RowStatus({ row }: { row: LedgerRow }): ReactNode {
  return row.risk !== null ? (
    <Stack space="space.050">
      <StatusBadge display={row.risk} />
      {row.riskNote !== null ? (
        <Text size="small" color="color.text.subtle">
          {row.riskNote}
        </Text>
      ) : null}
    </Stack>
  ) : (
    <LifecycleBadge display={row.lifecycle} />
  );
}

function Customer({ row }: { row: LedgerRow }): ReactNode {
  return (
    <Stack space="space.050">
      <Text maxLines={2}>{row.customerName}</Text>
      {row.isSynthetic ? <DemoScenarioTag /> : null}
    </Stack>
  );
}

const ISSUE_KEY = /^[A-Z][A-Z0-9]+-\d+$/;

/** The server's label ("PLAT-12", "PLAT-12, PLAT-20 +1", "No linked work"): keys become real links. */
function Work({ row }: { row: LedgerRow }): ReactNode {
  const tokens = row.issueLabel.split(/,\s*|\s+(?=\+\d)/).filter((t) => t.length > 0);
  if (!tokens.some((t) => ISSUE_KEY.test(t))) {
    return <Text color="color.text.subtle">{row.issueLabel}</Text>;
  }
  return (
    <Inline space="space.050" shouldWrap>
      {tokens.map((t) =>
        ISSUE_KEY.test(t) ? (
          <JiraIssueLink key={t} issueKey={t} />
        ) : (
          <Text key={t} color="color.text.subtle">
            {t}
          </Text>
        ),
      )}
    </Inline>
  );
}

function Promised({ row }: { row: LedgerRow }): ReactNode {
  return (
    <Stack space="space.0">
      <Text>{row.promised.date}</Text>
      <Text size="small" color="color.text.subtle">
        {row.promised.relative}
      </Text>
    </Stack>
  );
}

function Forecast({ row }: { row: LedgerRow }): ReactNode {
  return (
    <Stack space="space.0">
      <Text>{row.forecast.date}</Text>
      {row.forecast.source !== null ? (
        <Text size="small" color="color.text.subtle">
          {row.forecast.source}
        </Text>
      ) : null}
    </Stack>
  );
}

function SlackCell({ row }: { row: LedgerRow }): ReactNode {
  return row.slack === null ? (
    <Text color="color.text.subtle">—</Text>
  ) : (
    <SlackValue slack={row.slack} />
  );
}

function MonthRow({ pieces }: { pieces: readonly LabelPiece[] }): ReactNode {
  return (
    <Box xcss={fullWidth}>
      <Inline space="space.0">
        {pieces.map((p) =>
          p.kind === 'space' ? (
            <Box key={p.key} xcss={xcss({ width: `${String(p.widthPct)}%` })} />
          ) : (
            <Box
              key={p.key}
              xcss={xcss({ width: `${String(p.widthPct)}%`, paddingRight: 'space.050' })}
            >
              <Text size="small" color="color.text.subtle" maxLines={1}>
                {p.text}
              </Text>
            </Box>
          ),
        )}
      </Inline>
    </Box>
  );
}

/** A mini timeline with its words beside it, or the plain words when there is no delta. */
function MiniDelta({ row }: { row: LedgerRow }): ReactNode {
  return (
    <Stack space="space.050">
      {row.mini !== null ? <DeltaTrack geometry={row.mini} size="mini" /> : null}
      <Text size="small" color="color.text.subtle">
        {row.deltaName}
      </Text>
    </Stack>
  );
}

// ---- Wide: the full table with the shared-calendar timeline -------------------------------------------------

function WideTable({ view, onOpen }: { view: LedgerModel } & RowProps): ReactNode {
  const arr = view.arrVisible;
  const head = {
    cells: [
      { key: 'commitment', content: 'Commitment', width: arr ? 18 : 20 },
      { key: 'customer', content: 'Customer', width: 10 },
      { key: 'work', content: 'Jira work', width: 7 },
      { key: 'promised', content: 'Promised', width: 9 },
      { key: 'forecast', content: 'Forecast', width: 9 },
      {
        key: 'delta',
        width: arr ? 22 : 24,
        content: (
          <Stack space="space.050">
            <Text weight="semibold">Promise Delta</Text>
            <MonthRow pieces={monthHeader(view.axis.months, 3)} />
          </Stack>
        ),
      },
      { key: 'slack', content: 'Slack', width: 8 },
      { key: 'status', content: 'Status', width: 11 },
      ...(arr ? [{ key: 'arr', content: 'ARR', width: 6 }] : []),
    ],
  };
  const rows = view.rows.map((r) => ({
    key: r.id,
    cells: [
      { key: 'commitment', content: <OpenLink row={r} onOpen={onOpen} /> },
      { key: 'customer', content: <Customer row={r} /> },
      { key: 'work', content: <Work row={r} /> },
      { key: 'promised', content: <Promised row={r} /> },
      { key: 'forecast', content: <Forecast row={r} /> },
      {
        key: 'delta',
        content:
          r.timeline !== null ? (
            <DeltaTrack geometry={r.timeline} size="row" />
          ) : (
            <Text color="color.text.subtle">No delta</Text>
          ),
      },
      { key: 'slack', content: <SlackCell row={r} /> },
      { key: 'status', content: <RowStatus row={r} /> },
      ...(arr ? [{ key: 'arr', content: <ArrValue cell={r.arr} /> }] : []),
    ],
  }));
  return <DynamicTable caption="Customer commitments" isFixedSize head={head} rows={rows} />;
}

// ---- Medium: a compact table --------------------------------------------------------------------------------

function MediumTable({ view, onOpen }: { view: LedgerModel } & RowProps): ReactNode {
  const arr = view.arrVisible;
  const head = {
    cells: [
      { key: 'commitment', content: 'Commitment', width: arr ? 30 : 34 },
      { key: 'dates', content: 'Promised and forecast', width: arr ? 20 : 22 },
      { key: 'delta', content: 'Promise Delta and slack', width: 26 },
      { key: 'status', content: 'Status', width: arr ? 14 : 18 },
      ...(arr ? [{ key: 'arr', content: 'ARR', width: 10 }] : []),
    ],
  };
  const rows = view.rows.map((r) => ({
    key: r.id,
    cells: [
      {
        key: 'commitment',
        content: (
          <Stack space="space.050">
            <OpenLink row={r} onOpen={onOpen} />
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Text size="small" color="color.text.subtle">
                {r.customerName}
              </Text>
              {r.isSynthetic ? <DemoScenarioTag /> : null}
            </Inline>
          </Stack>
        ),
      },
      {
        key: 'dates',
        content: (
          <Stack space="space.050">
            <Promised row={r} />
            <Forecast row={r} />
          </Stack>
        ),
      },
      {
        key: 'delta',
        content: (
          <Stack space="space.050">
            {r.mini !== null ? <DeltaTrack geometry={r.mini} size="row" /> : null}
            <SlackCell row={r} />
          </Stack>
        ),
      },
      { key: 'status', content: <RowStatus row={r} /> },
      ...(arr ? [{ key: 'arr', content: <ArrValue cell={r.arr} /> }] : []),
    ],
  }));
  return <DynamicTable caption="Customer commitments" isFixedSize head={head} rows={rows} />;
}

// ---- Narrow: cards ------------------------------------------------------------------------------------------

function Card({
  row,
  arrVisible,
  onOpen,
}: { row: LedgerRow; arrVisible: boolean } & RowProps): ReactNode {
  return (
    <Box xcss={surface} testId={`ledger-card-${row.reference}`}>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="start" spread="space-between" shouldWrap>
          <OpenLink row={row} onOpen={onOpen} />
          <RowStatus row={row} />
        </Inline>
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Text color="color.text.subtle">{row.customerName}</Text>
          {row.isSynthetic ? <DemoScenarioTag /> : null}
        </Inline>
        <MiniDelta row={row} />
        <Inline space="space.200" shouldWrap>
          <Stack space="space.0">
            <Text size="small" color="color.text.subtle">
              Promised
            </Text>
            <Text>{row.promised.date}</Text>
          </Stack>
          <Stack space="space.0">
            <Text size="small" color="color.text.subtle">
              Forecast
            </Text>
            <Text>{row.forecast.date}</Text>
          </Stack>
          <Stack space="space.0">
            <Text size="small" color="color.text.subtle">
              Slack
            </Text>
            <SlackCell row={row} />
          </Stack>
          {arrVisible ? (
            <Stack space="space.0">
              <Text size="small" color="color.text.subtle">
                ARR
              </Text>
              <ArrValue cell={row.arr} />
            </Stack>
          ) : null}
        </Inline>
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Text size="small" color="color.text.subtle">
            Jira work
          </Text>
          <Work row={row} />
        </Inline>
      </Stack>
    </Box>
  );
}

function Cards({ view, onOpen }: { view: LedgerModel } & RowProps): ReactNode {
  return (
    <Stack space="space.150">
      {view.rows.map((r) => (
        <Card key={r.id} row={r} arrVisible={view.arrVisible} onOpen={onOpen} />
      ))}
    </Stack>
  );
}

/**
 * The three ledger layouts for one page of rows. Which one shows is decided by CSS only
 * (layout.ts); the others are removed from the accessibility tree, so a screen reader reads each
 * commitment once.
 */
export function LedgerRows({ view, onOpen }: { view: LedgerModel } & RowProps): ReactNode {
  return (
    <Box xcss={fullWidth}>
      <Box xcss={onlyWide}>
        <WideTable view={view} onOpen={onOpen} />
      </Box>
      <Box xcss={onlyMedium}>
        <MediumTable view={view} onOpen={onOpen} />
      </Box>
      <Box xcss={onlyNarrow}>
        <Cards view={view} onOpen={onOpen} />
      </Box>
    </Box>
  );
}
