import {
  Button,
  ButtonGroup,
  DatePicker,
  Heading,
  Label,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  SectionMessage,
  Stack,
  Text,
} from '@forge/react';
import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import { callApi } from './api';
import { Loading } from './parts';
import {
  demoClockText,
  demoErrorText,
  demoOutcomeAppearance,
  demoStatusText,
  jiraReadinessText,
} from './view-model';
import type { DemoStatusShape } from './view-model';

interface Outcome {
  readonly outcome: string;
  readonly messages: readonly string[];
}

type Busy = 'load' | 'reset' | 'clock' | null;

/**
 * Settings > Demo environment. Every action is authorised by the server (Jira administrators
 * only); this component only shows what the server reports and never claims success the server
 * did not return. Load sends nothing: owners and the synthetic markers are decided server-side.
 */
export function DemoEnvironment({ onChanged }: { onChanged: () => void }): ReactNode {
  const [status, setStatus] = useState<DemoStatusShape | null>(null);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [result, setResult] = useState<Outcome | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [confirming, setConfirming] = useState(false);
  const [clockDate, setClockDate] = useState('');
  const [clockError, setClockError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const r = await callApi<DemoStatusShape>('getDemoStatus');
    if (r.ok) {
      setStatus(r.data);
      setClockDate(r.data.demoClock.date ?? '');
      setError(null);
    } else setError(r.error);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = async (name: 'loadDemoData' | 'resetDemoData', kind: Busy): Promise<void> => {
    setBusy(kind);
    setResult(null);
    setError(null);
    const r = await callApi<Outcome>(name, name === 'resetDemoData' ? { confirm: true } : {});
    setBusy(null);
    setConfirming(false);
    if (r.ok) setResult(r.data);
    else setError(r.error);
    await refresh();
    onChanged();
  };

  const saveClock = async (value: string): Promise<void> => {
    setBusy('clock');
    setClockError(null);
    const r = await callApi('updateSettings', { settings: { demoClockDate: value } });
    setBusy(null);
    if (!r.ok) {
      if (r.error.field === 'demoClockDate') setClockError(r.error.message);
      else setError(r.error);
    }
    await refresh();
    onChanged();
  };

  return (
    <Stack space="space.200">
      <Heading size="medium">Demo environment</Heading>
      <Text>
        Load a reproducible sample scenario to explore how Kept tracks customer promises and Jira
        delivery risk.
      </Text>
      <Text>
        All demo records are synthetic and labelled Demo scenario. Load and reset never touch real
        commitments, Jira projects, issues or versions.
      </Text>

      {error !== null ? (
        <SectionMessage
          appearance={error.code === 'FORBIDDEN' ? 'warning' : 'error'}
          title={error.code === 'FORBIDDEN' ? 'Permission needed' : 'Demo action failed'}
        >
          <Text>{demoErrorText(error)}</Text>
        </SectionMessage>
      ) : null}

      {status === null && error === null ? <Loading label="Loading demo status" /> : null}

      {status !== null ? (
        <Stack space="space.100">
          <Text>Status: {demoStatusText(status)}</Text>
          <Text>Demo clock: {demoClockText(status.demoClock)}</Text>
          <Text>{jiraReadinessText(status.readiness)}</Text>
          {status.readiness.propertySyncPending.length > 0 ? (
            <Text>
              Property synchronization pending: {status.readiness.propertySyncPending.join(', ')}
            </Text>
          ) : null}
          <Text>
            Last result:{' '}
            {status.lastOperation === null
              ? 'none yet'
              : `${status.lastOperation.kind === 'LOAD' ? 'Load' : 'Reset'} on ${status.lastOperation.atLabel}: ${status.lastOperation.summary}`}
          </Text>
        </Stack>
      ) : null}

      {busy === 'load' ? <Loading label="Loading demo data" /> : null}
      {busy === 'reset' ? <Loading label="Resetting demo data" /> : null}

      {result !== null ? (
        <SectionMessage appearance={demoOutcomeAppearance(result.outcome)}>
          <Stack space="space.050">
            {result.messages.map((line) => (
              <Text key={line}>{line}</Text>
            ))}
          </Stack>
        </SectionMessage>
      ) : null}

      {status !== null ? (
        <ButtonGroup>
          <Button
            appearance="primary"
            isDisabled={busy !== null || status.state === 'BLOCKED'}
            onClick={() => void run('loadDemoData', 'load')}
          >
            Load demo data
          </Button>
          <Button
            appearance="warning"
            isDisabled={
              busy !== null || (status.state === 'NOT_LOADED' && !status.demoClock.active)
            }
            onClick={() => {
              setConfirming(true);
            }}
          >
            Reset demo data
          </Button>
        </ButtonGroup>
      ) : null}

      {status !== null ? (
        <Stack space="space.050">
          <Label labelFor="demoClockDate">Demo clock date</Label>
          <DatePicker
            id="demoClockDate"
            defaultValue={clockDate}
            onChange={(v: string) => {
              setClockDate(v);
            }}
          />
          {clockError !== null ? <Text>{clockError}</Text> : null}
          <Text>
            Synthetic demo records are evaluated as of this date. Real records always use today.
          </Text>
          <ButtonGroup>
            <Button isDisabled={busy !== null} onClick={() => void saveClock(clockDate)}>
              Set demo clock
            </Button>
            <Button
              isDisabled={busy !== null || !status.demoClock.active}
              onClick={() => void saveClock('')}
            >
              Turn off demo clock
            </Button>
          </ButtonGroup>
        </Stack>
      ) : null}

      {confirming ? (
        <Modal
          onClose={() => {
            setConfirming(false);
          }}
        >
          <ModalHeader>
            <ModalTitle>Reset demo scenario?</ModalTitle>
          </ModalHeader>
          <ModalBody>
            <Text>
              This removes only synthetic commitment records created by Kept&apos;s demo seeder.
              Real customer records and unrelated Jira resources will not be deleted.
            </Text>
          </ModalBody>
          <ModalFooter>
            <Button
              onClick={() => {
                setConfirming(false);
              }}
            >
              Cancel
            </Button>
            <Button
              appearance="danger"
              isDisabled={busy !== null}
              onClick={() => void run('resetDemoData', 'reset')}
            >
              Reset demo data
            </Button>
          </ModalFooter>
        </Modal>
      ) : null}
    </Stack>
  );
}
