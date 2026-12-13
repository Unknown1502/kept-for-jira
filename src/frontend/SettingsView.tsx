import {
  Button,
  ButtonGroup,
  ErrorMessage,
  HelperMessage,
  Label,
  SectionMessage,
  Stack,
  Text,
  Textfield,
} from '@forge/react';
import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import type { SettingsView as Settings } from '../application/settings-service';
import { callApi } from './api';
import { DemoEnvironment } from './DemoEnvironment';
import { ErrorBanner, eventText, Loading, PageHeader } from './parts';
import type { TextEvent } from './parts';

export function SettingsView({
  onBack,
  onDemoChanged,
}: {
  onBack: () => void;
  /** Lets the app refresh its demo clock banner after a demo action. */
  onDemoChanged: () => void;
}): ReactNode {
  const [current, setCurrent] = useState<Settings | null>(null);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [fieldError, setFieldError] = useState<{ field: string; message: string } | null>(null);
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    const r = await callApi<Settings>('getSettings');
    if (r.ok) {
      setCurrent(r.data);
      setForm({
        editorGroup: r.data.editorGroup ?? '',
        timeZone: r.data.timeZone,
        currency: r.data.currency,
        riskMarginDays: String(r.data.riskMarginDays),
        unplannedWindowDays: String(r.data.unplannedWindowDays),
        vendorName: r.data.vendorName ?? '',
      });
    } else setError(r.error);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (error !== null) return <ErrorBanner error={error} onRetry={() => void load()} />;
  if (current === null) return <Loading label="Loading settings" />;

  const save = async (): Promise<void> => {
    setFieldError(null);
    setSaved(false);
    const settings = {
      editorGroup: form['editorGroup'] ?? '',
      timeZone: form['timeZone'] ?? '',
      currency: form['currency'] ?? '',
      riskMarginDays: Number(form['riskMarginDays']),
      unplannedWindowDays: Number(form['unplannedWindowDays']),
      vendorName: form['vendorName'] ?? '',
    };
    const r = await callApi<Settings>('updateSettings', { settings });
    if (r.ok) {
      setCurrent(r.data);
      setSaved(true);
    } else if (r.error.field !== null)
      setFieldError({ field: r.error.field, message: r.error.message });
    else setError(r.error);
  };

  const field = (key: string, label: string, help: string): ReactNode => (
    <Stack space="space.050">
      <Label labelFor={key}>{label}</Label>
      <Textfield
        id={key}
        defaultValue={form[key] ?? ''}
        onChange={(e: TextEvent) => {
          setForm((f) => ({ ...f, [key]: eventText(e) }));
        }}
      />
      {fieldError?.field === key ? (
        <ErrorMessage>{fieldError.message}</ErrorMessage>
      ) : (
        <HelperMessage>{help}</HelperMessage>
      )}
    </Stack>
  );

  return (
    <Stack space="space.200">
      <PageHeader
        title="Kept settings"
        actions={<Button onClick={onBack}>Back to ledger</Button>}
      />
      <Text>Only Jira administrators can see and change these settings.</Text>
      {current.editorGroup === null ? (
        <SectionMessage appearance="warning" title="No editor group yet">
          <Text>
            Until you name a Jira group below, nobody can create or edit commitments, or see ARR.
          </Text>
        </SectionMessage>
      ) : null}
      {saved ? (
        <SectionMessage appearance="success">
          <Text>Settings saved.</Text>
        </SectionMessage>
      ) : null}
      {field(
        'editorGroup',
        'Commitment Editors group',
        'Members of this Jira group can create and edit commitments and see ARR.',
      )}
      {field(
        'timeZone',
        'Time zone',
        'IANA name, for example Europe/Berlin. Decides what "today" means for due dates.',
      )}
      {field('currency', 'Currency', 'ISO 4217 code used to display ARR, for example USD.')}
      {field(
        'riskMarginDays',
        'Watch margin (days)',
        'Forecasts within this many days of the due date are shown as Watch.',
      )}
      {field(
        'unplannedWindowDays',
        'Unplanned window (days)',
        'A commitment with no linked work due within this many days is Unplanned.',
      )}
      {field(
        'vendorName',
        'Vendor name',
        'Shown to customers in the service portal. Leave blank to show "Your vendor".',
      )}
      <ButtonGroup>
        <Button appearance="primary" onClick={() => void save()}>
          Save settings
        </Button>
      </ButtonGroup>
      <DemoEnvironment onChanged={onDemoChanged} />
    </Stack>
  );
}
