import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import type { SettingsResponse as Settings } from '../application/settings-service';
import { AcceptanceSetup } from './AcceptanceSetup';
import { callApi } from './api';
import { rulesForm, rulesPayload } from './discovery-view';
import type { RulesForm } from './discovery-view';
import { editorGroupNotice } from './settings-view';
import { Banner, Btn, ErrorBanner, Field, FormSection, Loading, PageHeader, valueOf } from './ui';

export function SettingsView({ onBack }: { onBack: () => void }): ReactNode {
  const [current, setCurrent] = useState<Settings | null>(null);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [fieldError, setFieldError] = useState<{ field: string; message: string } | null>(null);
  const [saved, setSaved] = useState(false);
  const [rules, setRules] = useState<RulesForm>(rulesForm(null));
  const [rulesSaved, setRulesSaved] = useState(false);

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
      setRules(rulesForm(r.data.discovery));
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
    const group = (form['editorGroup'] ?? '').trim();
    const settings = {
      // Blank means "not chosen yet": nothing is sent, so the other settings can still be saved.
      ...(group === '' ? {} : { editorGroup: group }),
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

  const saveRules = async (): Promise<void> => {
    setFieldError(null);
    setRulesSaved(false);
    const r = await callApi<Settings>('updateSettings', {
      settings: { discovery: rulesPayload(rules) },
    });
    if (r.ok) {
      setCurrent(r.data);
      setRules(rulesForm(r.data.discovery));
      setRulesSaved(true);
    } else if (r.error.field !== null)
      setFieldError({ field: r.error.field, message: r.error.message });
    else setError(r.error);
  };

  const ruleField = (
    key: Exclude<keyof RulesForm, 'enabled'>,
    label: string,
    help: string,
  ): ReactNode => {
    const id = `discovery.${key}`;
    return (
      <Field
        id={id}
        label={label}
        help={help}
        error={fieldError?.field === id ? fieldError.message : null}
      >
        <input
          id={id}
          className="input"
          value={rules[key]}
          aria-invalid={fieldError?.field === id}
          onChange={(e) => {
            const value = valueOf(e);
            setRules((f) => ({ ...f, [key]: value }));
          }}
        />
      </Field>
    );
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
      <EditorGroupBanner settings={current} />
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

      <FormSection
        title="Discovery rules"
        note="Which Jira issues Kept suggests to editors as possible customer promises. Editors still decide; nothing is recorded automatically."
      >
        <div className="stack">
          {rulesSaved ? <Banner appearance="success">Discovery rules saved.</Banner> : null}
          {fieldError?.field === 'discovery' ? (
            <Banner appearance="error">{fieldError.message}</Banner>
          ) : null}
          <label className="row" htmlFor="discovery.enabled" style={{ gap: 8 }}>
            <input
              id="discovery.enabled"
              type="checkbox"
              checked={rules.enabled}
              onChange={(e) => {
                const checked = e.target.checked;
                setRules((f) => ({ ...f, enabled: checked }));
              }}
            />
            Suggest matching Jira issues in Discovery
          </label>
          <div className="form-grid">
            {ruleField(
              'label',
              'Label',
              'Issues with this Jira label are suggested, for example customer-commitment.',
            )}
            {ruleField(
              'contractDateField',
              'Contract date field',
              'A custom date field id such as customfield_10042. The Jira due date is never used.',
            )}
            {ruleField(
              'customerField',
              'Customer field',
              'A custom field id that names the customer, such as customfield_10043.',
            )}
            {ruleField(
              'projectKeys',
              'Only in projects',
              'Comma-separated project keys, for example PLAT, MOBILE. Blank means all projects.',
            )}
            {ruleField(
              'issueTypes',
              'Only issue types',
              'Comma-separated, for example Epic, Story. Blank means all types.',
            )}
          </div>
          {ruleField(
            'jql',
            'Extra JQL',
            'Optional. Also suggests issues this query finds, run as the person opening Discovery. Leave out ORDER BY.',
          )}
          <div className="row">
            <Btn kind="primary" onClick={() => void saveRules()}>
              Save discovery rules
            </Btn>
          </div>
        </div>
      </FormSection>

      <AcceptanceSetup />
    </div>
  );
}

function EditorGroupBanner({ settings }: { settings: Settings }): ReactNode {
  const notice = editorGroupNotice(settings.editorGroupCheck, settings.editorGroup);
  return (
    <Banner appearance={notice.appearance} title={notice.title}>
      {notice.lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </Banner>
  );
}
