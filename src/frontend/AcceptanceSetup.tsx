import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import type { AcceptanceSetup as Setup } from '../application/acceptance-setup';
import type { RequestTypeSummary, ServiceDeskSummary } from '../application/ports';
import type { SettingsView } from '../application/settings-service';
import { callApi } from './api';
import { Banner, Btn, ErrorBanner, Field, FormSection, Loading, valueOf } from './ui';

/**
 * Settings > Customer acceptance. An administrator picks the Jira Service Management service desk
 * and request type that delivery-confirmation requests are raised in, and names, for each customer,
 * the portal customer (Atlassian account id) the request is raised for. Nothing here is a default:
 * until it is complete, Kept records "acceptance not set up" instead of raising a request.
 */
export function AcceptanceSetup(): ReactNode {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [desks, setDesks] = useState<readonly ServiceDeskSummary[] | null>(null);
  const [types, setTypes] = useState<readonly RequestTypeSummary[]>([]);
  const [deskId, setDeskId] = useState('');
  const [typeId, setTypeId] = useState('');
  const [contacts, setContacts] = useState<Record<string, string>>({});
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadTypes = useCallback(async (id: string): Promise<void> => {
    if (id === '') {
      setTypes([]);
      return;
    }
    const r = await callApi<readonly RequestTypeSummary[]>('listRequestTypes', {
      serviceDeskId: id,
    });
    if (r.ok) {
      setTypes(r.data);
      setProblem(null);
    } else setProblem(r.error.message);
  }, []);

  const load = useCallback(async () => {
    const [s, d] = await Promise.all([
      callApi<Setup>('getAcceptanceSetup'),
      callApi<readonly ServiceDeskSummary[]>('listServiceDesks'),
    ]);
    if (!s.ok) {
      setError(s.error);
      return;
    }
    setSetup(s.data);
    setDeskId(s.data.serviceDeskId ?? '');
    setTypeId(s.data.requestTypeId ?? '');
    setContacts(
      Object.fromEntries(s.data.customers.map((c) => [c.customerKey, c.contactAccountId ?? ''])),
    );
    if (d.ok) setDesks(d.data);
    else {
      setDesks([]);
      setProblem(d.error.message);
    }
    await loadTypes(s.data.serviceDeskId ?? '');
  }, [loadTypes]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error !== null) return <ErrorBanner error={error} onRetry={() => void load()} />;
  if (setup === null || desks === null) return <Loading label="Loading customer acceptance" />;

  const save = async (): Promise<void> => {
    setBusy(true);
    setSaved(false);
    setProblem(null);
    const r = await callApi<SettingsView>('updateSettings', {
      settings: { jsmServiceDeskId: deskId, jsmRequestTypeId: typeId, customerContacts: contacts },
    });
    setBusy(false);
    if (r.ok) {
      setSaved(true);
      await load();
    } else setProblem(r.error.message);
  };

  const missing = [
    setup.serviceDeskId === null ? 'a service desk' : null,
    setup.requestTypeId === null ? 'a request type' : null,
    setup.customers.some((c) => c.contactAccountId === null)
      ? 'a contact for every customer'
      : null,
  ].filter((m): m is string => m !== null);

  return (
    <FormSection
      title="Customer acceptance"
      note="Where Kept asks a customer to confirm a delivery, in Jira Service Management."
    >
      {setup.ready ? (
        <Banner appearance="success" title="Ready">
          Delivery-confirmation requests can be raised for every customer listed.
        </Banner>
      ) : (
        <Banner appearance="warning" title="Acceptance is not set up yet">
          {`Still needed: ${missing.join(', ')}. Until then a delivered commitment stays "Delivered, awaiting acceptance" and no request is raised.`}
        </Banner>
      )}
      {saved ? <Banner appearance="success">Acceptance settings saved.</Banner> : null}
      {problem === null ? null : <Banner appearance="error">{problem}</Banner>}
      <div className="form-grid">
        <Field
          id="jsm-desk"
          label="Service desk"
          help="The service desk the customer sees the request in."
        >
          <select
            id="jsm-desk"
            className="select"
            value={deskId}
            onChange={(e) => {
              const id = valueOf(e);
              setDeskId(id);
              setTypeId('');
              void loadTypes(id);
            }}
          >
            <option value="">Choose a service desk</option>
            {desks.map((d) => (
              <option key={d.id} value={d.id}>{`${d.name} (${d.projectKey})`}</option>
            ))}
          </select>
        </Field>
        <Field
          id="jsm-type"
          label="Request type"
          help="Use a type whose only required fields are Summary and Description."
        >
          <select
            id="jsm-type"
            className="select"
            value={typeId}
            disabled={deskId === ''}
            onChange={(e) => {
              setTypeId(valueOf(e));
            }}
          >
            <option value="">Choose a request type</option>
            {types.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="stack-sm">
        <h3>Who confirms for each customer</h3>
        {setup.customers.length === 0 ? (
          <p className="muted">No customers yet. Add a commitment first.</p>
        ) : (
          setup.customers.map((c, i) => (
            <Field
              key={c.customerKey}
              id={`contact-${String(i)}`}
              label={c.customerName}
              help="Atlassian account id of the customer in the portal. The request is raised for them."
            >
              <input
                id={`contact-${String(i)}`}
                className="input"
                value={contacts[c.customerKey] ?? ''}
                placeholder="Account id"
                onChange={(e) => {
                  setContacts((m) => ({ ...m, [c.customerKey]: valueOf(e) }));
                }}
              />
            </Field>
          ))
        )}
        {setup.truncated ? (
          <p className="muted sm">More customers exist than are listed here.</p>
        ) : null}
      </div>
      <div className="row">
        <Btn kind="primary" disabled={busy} onClick={() => void save()}>
          Save acceptance settings
        </Btn>
      </div>
    </FormSection>
  );
}
