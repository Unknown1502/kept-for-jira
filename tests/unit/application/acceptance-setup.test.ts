import { describe, expect, it } from 'vitest';

import { contactSettingKey } from '../../../src/application/acceptance-config';
import { ensureAcceptanceRequested } from '../../../src/application/acceptance-request';
import {
  getAcceptanceSetup,
  listRequestTypes,
  listServiceDesks,
} from '../../../src/application/acceptance-setup';
import { getSettings, updateSettings } from '../../../src/application/settings-service';
import { activeLinkedCommitment, ADMIN, EDITOR, VIEWER } from '../../helpers/scenario';

describe('acceptance setup is for Jira administrators only', () => {
  it('refuses editors and viewers on every call', async () => {
    const { world } = await activeLinkedCommitment();
    for (const who of [EDITOR, VIEWER]) {
      for (const r of [
        await getAcceptanceSetup(world.deps, who),
        await listServiceDesks(world.deps, who),
        await listRequestTypes(world.deps, who, '7'),
      ]) {
        expect(!r.ok && r.error.code).toBe('FORBIDDEN');
      }
    }
  });

  it('lists service desks and request types, validating the desk id', async () => {
    const { world } = await activeLinkedCommitment();
    const desks = await listServiceDesks(world.deps, ADMIN);
    expect(desks.ok && desks.value).toEqual([
      { id: '7', name: 'Customer Care', projectKey: 'CARE' },
    ]);
    const types = await listRequestTypes(world.deps, ADMIN, '7');
    expect(types.ok && types.value).toEqual([{ id: '31', name: 'Confirm delivery' }]);
    const bad = await listRequestTypes(world.deps, ADMIN, '7/../x');
    expect(!bad.ok && bad.error.field).toBe('serviceDeskId');
  });
});

describe('acceptance setup state', () => {
  it('starts incomplete, lists each customer, and becomes ready once everything is mapped', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const first = await getAcceptanceSetup(world.deps, ADMIN);
    expect(first.ok && first.value.ready).toBe(false);
    expect(first.ok && first.value.customers).toHaveLength(1);
    const customerKey = first.ok ? (first.value.customers[0]?.customerKey ?? '') : '';
    expect(first.ok && first.value.customers[0]?.contactAccountId).toBeNull();

    const saved = await updateSettings(world.deps, ADMIN, {
      jsmServiceDeskId: '7',
      jsmRequestTypeId: 31,
      customerContacts: { [customerKey]: ' acct-portal-1 ' },
    });
    expect(saved.ok && saved.value).toMatchObject({
      jsmServiceDeskId: '7',
      jsmRequestTypeId: '31',
    });
    const ready = await getAcceptanceSetup(world.deps, ADMIN);
    expect(ready.ok && ready.value.ready).toBe(true);
    expect(ready.ok && ready.value.customers[0]?.contactAccountId).toBe('acct-portal-1');
    expect(world.settings.get(contactSettingKey(customerKey))).toBe('acct-portal-1');
    expect(commitment.customerName.length).toBeGreaterThan(0);
    // the change is audited like any other settings change
    expect(world.audit.map((a) => a.type)).toContain('SETTINGS_CHANGED');
  });

  it('clears a contact with an empty value and rejects malformed input without writing', async () => {
    const { world } = await activeLinkedCommitment();
    const key = 'name:acme';
    await updateSettings(world.deps, ADMIN, { customerContacts: { [key]: 'acct-1' } });
    await updateSettings(world.deps, ADMIN, { customerContacts: { [key]: '' } });
    expect(world.settings.get(contactSettingKey(key))).toBe('');
    const before = world.settings.size;
    for (const bad of [
      { jsmServiceDeskId: '7/../x' },
      { jsmRequestTypeId: 'abc' },
      { jsmServiceDeskId: -4 },
      { customerContacts: 'nope' },
      { customerContacts: { [key]: 'has spaces' } },
      { customerContacts: { [key]: 5 } },
      { customerContacts: { '': 'acct-1' } },
    ]) {
      const r = await updateSettings(world.deps, ADMIN, bad);
      expect(r.ok, JSON.stringify(bad)).toBe(false);
    }
    expect(world.settings.size).toBe(before);
    const view = await getSettings(world.deps, ADMIN);
    expect(view.ok && view.value.jsmServiceDeskId).toBeNull();
  });
});

describe('a JSM refusal is recorded with its status and a closed code, nothing else', () => {
  async function loadedCommitment() {
    const { world, commitment } = await activeLinkedCommitment();
    const loaded = await world.deps.commitments.getById(commitment.id);
    if (loaded === null) throw new Error('missing commitment');
    return { world, loaded };
  }

  it('an authoritative refusal is REQUEST_REFUSED with HTTP_<status>, logged without any body', async () => {
    const { world, loaded } = await loadedCommitment();
    world.behaviour.dispatch = () => ({ kind: 'REFUSE', status: 403 });
    const r = await ensureAcceptanceRequested(world.deps, loaded, null, 'corr-2');
    expect(r.ok).toBe(true);
    const row = await world.deps.acceptances.getByCommitmentCycle(loaded.id, loaded.deliveryCycle);
    expect(row).toMatchObject({ state: 'REQUEST_REFUSED', lastErrorCode: 'HTTP_403' });
    const failed = world.logs.find((l) => l.event === 'acceptance.request_failed');
    expect(failed?.fields).toMatchObject({
      code: 'HTTP_403',
      phase: 'POST_DISPATCH',
      httpStatus: 403,
    });
    expect(JSON.stringify(failed?.fields)).not.toMatch(/message|stack/i);
    expect(world.gatewayCalls).toHaveLength(1);
  });

  it('an unexpected error from the gateway is an UNKNOWN outcome, never a retryable failure, and never logs its message', async () => {
    const { world, loaded } = await loadedCommitment();
    world.deps.acceptanceGateway.dispatch = () => Promise.reject(new Error('boom ada@example.com'));
    const r = await ensureAcceptanceRequested(world.deps, loaded, null, 'corr-3');
    expect(r.ok).toBe(true);
    const row = await world.deps.acceptances.getByCommitmentCycle(loaded.id, loaded.deliveryCycle);
    expect(row).toMatchObject({ state: 'REQUEST_OUTCOME_UNKNOWN', lastErrorCode: 'GATEWAY_ERROR' });
    const unknown = world.logs.find((l) => l.event === 'acceptance.outcome_unknown');
    expect(unknown?.fields).toMatchObject({ code: 'GATEWAY_ERROR' });
    expect(JSON.stringify(world.logs)).not.toContain('ada@');
    expect(JSON.stringify(world.audit)).not.toContain('ada@');
  });
});

describe('a missing acceptance setup is recorded, not hidden', () => {
  it('marks the request failed with the exact missing piece, audits it, and sends nothing', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const loaded = await world.deps.commitments.getById(commitment.id);
    if (loaded === null) throw new Error('missing commitment');
    world.behaviour.preflightMissing = 'CUSTOMER_CONTACT';
    const r = await ensureAcceptanceRequested(world.deps, loaded, null, 'corr-1');
    expect(r.ok).toBe(false);
    const row = await world.deps.acceptances.getByCommitmentCycle(loaded.id, loaded.deliveryCycle);
    expect(row).toMatchObject({
      state: 'REQUEST_FAILED',
      lastErrorCode: 'NOT_CONFIGURED_CUSTOMER_CONTACT',
    });
    expect(world.audit.find((a) => a.type === 'ACCEPTANCE_REQUEST_FAILED')?.afterJson).toContain(
      'NOT_CONFIGURED_CUSTOMER_CONTACT',
    );
    expect(world.gatewayCalls).toHaveLength(0);
  });
});
