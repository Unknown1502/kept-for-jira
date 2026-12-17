import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import type { SettingsView as Settings } from '../application/settings-service';
import { AcceptanceSetup } from './AcceptanceSetup';
import { callApi } from './api';
import { Banner, Btn, ErrorBanner, Field, FormSection, Loading, PageHeader, valueOf } from './ui';

export function SettingsView({ onBack }: { onBack: () => void }): ReactNode {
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
    <Field
      id={key}
      label={label}
      help={help}
      error={fieldError?.field === key ? fieldError.message : null}
    >
      <input
        id={key}
        className="input"
        value={form[key] ?? ''}
        aria-invalid={fieldError?.field === key}
        onChange={(e) => {
          setForm((f) => ({ ...f, [key]: valueOf(e) }));
        }}
      />
    </Field>
  );

  return (
    <div className="stack-lg form-narrow">
      <PageHeader
        title="Kept settings"
        subtitle="Only Jira administrators can see and change these settings."
        actions={<Btn onClick={onBack}>Back to ledger</Btn>}
      />
      {current.editorGroup === null ? (
        <Banner appearance="warning" title="No editor group yet">
          Until you name a Jira group below, nobody can create or edit commitments, or see ARR.
        </Banner>
      ) : null}
      {saved ? <Banner appearance="success">Settings saved.</Banner> : null}

      <FormSection
        title="Access and time"
        note="Who can edit, and what today means for a due date."
      >
        <div className="form-grid">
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
        </div>
      </FormSection>

      <FormSection
        title="Forecast and portal"
        note="When a promise turns Watch or Unplanned, and what customers see."
      >
        <div className="form-grid">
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
        </div>
      </FormSection>

      <div className="row">
        <Btn kind="primary" onClick={() => void save()}>
          Save settings
        </Btn>
      </div>

      <AcceptanceSetup />
    </div>
  );
}
