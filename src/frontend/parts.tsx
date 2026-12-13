import {
  Box,
  Button,
  Heading,
  Inline,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
} from '@forge/react';
import type { ReactNode } from 'react';

import { errorMessage, lifecycleLabel, statusStyle } from './view-model';

export function StatusLozenge({ status }: { status: string }): ReactNode {
  const s = statusStyle(status);
  // The label is always text, so colour is never the only signal.
  return <Lozenge appearance={s.appearance}>{s.label}</Lozenge>;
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
