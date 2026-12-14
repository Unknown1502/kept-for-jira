import {
  Box,
  Button,
  Heading,
  Icon,
  Inline,
  Link,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
} from '@forge/react';
import type { IconProps } from '@forge/react';
import type { ReactNode } from 'react';

import type { SlackText, Tone } from '../application/presentation/format';
import type { ArrCell } from '../application/presentation/portfolio';
import { riskDisplay } from '../application/presentation/status';
import type { LifecycleDisplay, RiskDisplay } from '../application/presentation/status';
import { errorMessage, lifecycleLabel } from './view-model';

/**
 * Forecast risk: glyph + word + colour, from the one status mapping (presentation/status.ts).
 * The glyph is decorative (the word is right next to it), so removing colour or the icon still
 * leaves the state readable.
 */
export function StatusBadge({
  display,
  legacy,
}: {
  display: RiskDisplay;
  /** The panel header uses the legacy lozenge types, like the manifest's static status field. */
  legacy?: boolean;
}): ReactNode {
  return (
    <Inline space="space.050" alignBlock="center">
      <Icon
        glyph={display.glyph}
        color={display.iconToken as NonNullable<IconProps['color']>}
        label=""
        size="small"
      />
      <Lozenge appearance={legacy === true ? display.legacyLozenge : display.lozenge}>
        {display.label}
      </Lozenge>
    </Inline>
  );
}

/** A raw evaluation status string (simulation results): unknown values read as Unknown. */
export function StatusLozenge({ status }: { status: string }): ReactNode {
  return <StatusBadge display={riskDisplay(status)} />;
}

/** Lifecycle is its own dimension: neutral lozenge, its own glyph, never a risk colour. */
export function LifecycleBadge({ display }: { display: LifecycleDisplay }): ReactNode {
  return (
    <Inline space="space.050" alignBlock="center">
      <Icon glyph={display.glyph} color="color.icon.subtle" label="" size="small" />
      <Lozenge appearance="default">{display.label}</Lozenge>
    </Inline>
  );
}

/**
 * ARR as the server sent it: an amount, "Not in source", "Not set" or "Restricted". The text is
 * the server's; missing is never turned into $0 and a restricted cell holds no amount at all.
 */
export function ArrValue({ cell }: { cell: ArrCell }): ReactNode {
  return cell.kind === 'value' ? (
    <Text>{cell.text}</Text>
  ) : (
    <Text color="color.text.subtle">{cell.text}</Text>
  );
}

const TONE_COLOR: Readonly<
  Record<
    Tone,
    | 'color.text'
    | 'color.text.subtle'
    | 'color.text.success'
    | 'color.text.warning'
    | 'color.text.danger'
  >
> = {
  success: 'color.text.success',
  warning: 'color.text.warning',
  danger: 'color.text.danger',
  neutral: 'color.text',
  subtle: 'color.text.subtle',
};

/** The slack figure in the server's wording, coloured by the server's tone, never re-derived. */
export function SlackValue({
  slack,
  showWords,
}: {
  slack: SlackText;
  showWords?: boolean;
}): ReactNode {
  return (
    <Stack space="space.0">
      <Text weight="semibold" color={TONE_COLOR[slack.tone]}>
        {slack.figure}
      </Text>
      {showWords === true ? (
        <Text size="small" color="color.text.subtle">
          {slack.words}
        </Text>
      ) : null}
    </Stack>
  );
}

/** A Jira work item key as a real link into Jira (relative, so it stays on the user's site). */
export function JiraIssueLink({ issueKey }: { issueKey: string }): ReactNode {
  return <Link href={`/browse/${encodeURIComponent(issueKey)}`}>{issueKey}</Link>;
}

/** Marks a synthetic record created by the demo seeder (server-set flag, never client-chosen). */
export function DemoScenarioTag(): ReactNode {
  return <Lozenge appearance="new">Demo scenario</Lozenge>;
}

export function LifecycleLozenge({ state }: { state: string }): ReactNode {
  return <Lozenge appearance="default">{lifecycleLabel(state)}</Lozenge>;
}

export function Loading({ label }: { label: string }): ReactNode {
  return (
    <Inline space="space.100" alignBlock="center">
      <Spinner size="medium" label={label} />
      <Text>{label}</Text>
    </Inline>
  );
}

export function ErrorBanner({
  error,
  onRetry,
}: {
  error: { code: string; message: string };
  onRetry?: () => void;
}): ReactNode {
  const denied = error.code === 'FORBIDDEN';
  return (
    <SectionMessage
      title={denied ? 'Permission needed' : 'Something went wrong'}
      appearance={denied ? 'warning' : 'error'}
    >
      <Stack space="space.100">
        <Text>{errorMessage(error)}</Text>
        {onRetry !== undefined && !denied ? <Button onClick={onRetry}>Try again</Button> : null}
      </Stack>
    </SectionMessage>
  );
}

export function PageHeader({ title, actions }: { title: string; actions?: ReactNode }): ReactNode {
  return (
    <Inline space="space.200" alignBlock="center" spread="space-between">
      <Heading size="large">{title}</Heading>
      <Box>{actions}</Box>
    </Inline>
  );
}

/** UI Kit change events carry the typed text on `target.value` (typed loosely by the platform). */
export interface TextEvent {
  readonly target: { readonly value?: unknown };
}

export function eventText(e: TextEvent): string {
  const v = e.target.value;
  return typeof v === 'string' ? v : '';
}
