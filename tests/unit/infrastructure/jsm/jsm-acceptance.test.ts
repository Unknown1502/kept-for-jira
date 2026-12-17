import { describe, expect, it } from 'vitest';

import {
  AcceptanceNotConfiguredError,
  contactSettingKey,
  JSM_REQUEST_TYPE_KEY,
  JSM_SERVICE_DESK_KEY,
} from '../../../../src/application/acceptance-config';
import type { SettingsRepository } from '../../../../src/application/ports';
import type { JiraActor, JiraResponse } from '../../../../src/infrastructure/jira/jira-gateway';
import { createJsmAcceptanceGateway } from '../../../../src/infrastructure/jsm/jsm-acceptance';
import { createJsmDirectory } from '../../../../src/infrastructure/jsm/jsm-directory';
import type { CreateRequestBody, JsmGateway } from '../../../../src/infrastructure/jsm/jsm-gateway';

const logger = { info: () => undefined, warn: () => undefined, error: () => undefined };
const sleep = (): Promise<void> => Promise.resolve();
const res = (status: number, body: unknown = null): JiraResponse => ({
  status,
  body,
  retryAfterSeconds: null,
});

class FakeJsm implements JsmGateway {
  created: CreateRequestBody[] = [];
  finds: string[] = [];
  desks: JiraResponse = res(200, { values: [] });
  types: JiraResponse = res(200, { values: [] });
  lookup: JiraResponse = res(200, { values: [] });
  create: JiraResponse = res(201, {
    issueId: '10500',
    issueKey: 'CARE-7',
    reporter: { accountId: 'acct-portal-1' },
  });
  actors: JiraActor[] = [];
  listServiceDesks(actor: JiraActor): Promise<JiraResponse> {
    this.actors.push(actor);
    return Promise.resolve(this.desks);
  }
  listRequestTypes(actor: JiraActor): Promise<JiraResponse> {
    this.actors.push(actor);
    return Promise.resolve(this.types);
  }
  createRequest(body: CreateRequestBody): Promise<JiraResponse> {
    this.created.push(body);
    return Promise.resolve(this.create);
  }
  findRequests(_desk: string, term: string): Promise<JiraResponse> {
    this.finds.push(term);
    return Promise.resolve(this.lookup);
  }
}

function settings(values: Record<string, string>): SettingsRepository {
  return {
    get: (k: string) => Promise.resolve(values[k] ?? null),
  } as unknown as SettingsRepository;
}

const CONFIGURED = (): Record<string, string> => ({
  [JSM_SERVICE_DESK_KEY]: '7',
  [JSM_REQUEST_TYPE_KEY]: '31',
  [contactSettingKey('name:globex logistics')]: 'acct-portal-1',
});

const INPUT = {
  commitmentId: 'c0ffee00-0000-4000-8000-000000000001',
  deliveryCycle: 1,
  title: 'Bulk CSV import of shipment manifests',
  dueDate: '2027-02-15' as never,
  deliveredOn: null,
  customerKey: 'name:globex logistics',
};

describe('JSM acceptance gateway', () => {
  it('raises the request for the mapped portal customer and returns its key and reporter', async () => {
    const jsm = new FakeJsm();
    const gateway = createJsmAcceptanceGateway({
      jsm,
      settings: settings(CONFIGURED()),
      sleep,
      logger,
    });
    expect(await gateway.createRequest(INPUT)).toEqual({
      requestKey: 'CARE-7',
      requestId: '10500',
      reporterAccountId: 'acct-portal-1',
    });
    expect(jsm.created).toHaveLength(1);
    const body = jsm.created[0] as CreateRequestBody;
    expect(body).toMatchObject({
      serviceDeskId: '7',
      requestTypeId: '31',
      raiseOnBehalfOf: 'acct-portal-1',
    });
    expect(body.summary).toContain('[KEPT-C0FFEE00-C1]');
    expect(jsm.finds).toEqual(['KEPT-C0FFEE00-C1']);
  });

  it('puts only an allow-list in the customer-visible request (no ARR, forecast, owner or key)', async () => {
    const jsm = new FakeJsm();
    const gateway = createJsmAcceptanceGateway({
      jsm,
      settings: settings(CONFIGURED()),
      sleep,
      logger,
    });
    await gateway.createRequest(INPUT);
    const text = JSON.stringify(jsm.created[0]);
    expect(text).not.toMatch(/arr|forecast|slack|owner|consequence|PLAT-/i);
  });

  it('reuses an existing request carrying the marker instead of creating a second', async () => {
    const jsm = new FakeJsm();
    jsm.lookup = res(200, {
      values: [
        {
          issueId: 10444,
          issueKey: 'CARE-3',
          reporter: { accountId: 'acct-portal-1' },
          requestFieldValues: [
            { fieldId: 'summary', value: 'Please confirm delivery: x [KEPT-C0FFEE00-C1]' },
          ],
        },
        { issueId: 1, issueKey: 'CARE-1', requestFieldValues: [{ value: 'unrelated' }] },
      ],
    });
    const gateway = createJsmAcceptanceGateway({
      jsm,
      settings: settings(CONFIGURED()),
      sleep,
      logger,
    });
    expect(await gateway.createRequest(INPUT)).toMatchObject({
      requestKey: 'CARE-3',
      requestId: '10444',
    });
    expect(jsm.created).toHaveLength(0);
  });

  it('throws instead of creating blind when the lookup fails', async () => {
    const jsm = new FakeJsm();
    jsm.lookup = res(500);
    const gateway = createJsmAcceptanceGateway({
      jsm,
      settings: settings(CONFIGURED()),
      sleep,
      logger,
    });
    await expect(gateway.createRequest(INPUT)).rejects.toThrow('lookup failed');
    expect(jsm.created).toHaveLength(0);
  });

  it('surfaces a failed creation so the acceptance stays retryable', async () => {
    const jsm = new FakeJsm();
    jsm.create = res(400);
    const gateway = createJsmAcceptanceGateway({
      jsm,
      settings: settings(CONFIGURED()),
      sleep,
      logger,
    });
    await expect(gateway.createRequest(INPUT)).rejects.toThrow('creation failed: 400');
  });

  it.each([
    [JSM_SERVICE_DESK_KEY, 'SERVICE_DESK'],
    [JSM_REQUEST_TYPE_KEY, 'REQUEST_TYPE'],
    [contactSettingKey('name:globex logistics'), 'CUSTOMER_CONTACT'],
  ])('refuses to run without %s and says what is missing', async (key, missing) => {
    const values = { ...CONFIGURED(), [key]: '' };
    const jsm = new FakeJsm();
    const gateway = createJsmAcceptanceGateway({ jsm, settings: settings(values), sleep, logger });
    const error = await gateway.createRequest(INPUT).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AcceptanceNotConfiguredError);
    expect((error as AcceptanceNotConfiguredError).missing).toBe(missing);
    expect(jsm.created).toHaveLength(0);
    expect(jsm.finds).toHaveLength(0);
  });

  it('refuses malformed ids and contacts before any call', async () => {
    const jsm = new FakeJsm();
    const bad = { ...CONFIGURED(), [JSM_SERVICE_DESK_KEY]: '7/../../x' };
    const gateway = createJsmAcceptanceGateway({ jsm, settings: settings(bad), sleep, logger });
    await expect(gateway.createRequest(INPUT)).rejects.toBeInstanceOf(AcceptanceNotConfiguredError);
    expect(jsm.finds).toHaveLength(0);
  });
});

describe('JSM directory (as the invoking administrator)', () => {
  const directory = (jsm: FakeJsm, invoker = 'acct-admin-1') =>
    createJsmDirectory({ gateway: jsm, invokerAccountId: invoker, sleep, logger });

  it('lists service desks and request types as the user, skipping malformed ids', async () => {
    const jsm = new FakeJsm();
    jsm.desks = res(200, {
      values: [
        { id: '7', projectName: 'Customer Care', projectKey: 'CARE' },
        { id: 'x/../1', projectName: 'Bad' },
      ],
    });
    jsm.types = res(200, { values: [{ id: '31', name: 'Confirm delivery' }, { id: 0 }] });
    const d = directory(jsm);
    expect(await d.listServiceDesks('acct-admin-1')).toEqual({
      ok: true,
      serviceDesks: [{ id: '7', name: 'Customer Care', projectKey: 'CARE' }],
    });
    expect(await d.listRequestTypes('acct-admin-1', '7')).toEqual({
      ok: true,
      requestTypes: [{ id: '31', name: 'Confirm delivery' }],
    });
    expect(jsm.actors).toEqual(['user', 'user']);
  });

  it('answers only for the invoker, validates the desk id and maps failures', async () => {
    const jsm = new FakeJsm();
    const d = directory(jsm);
    expect(await d.listServiceDesks('acct-other')).toEqual({ ok: false, reason: 'FETCH_FAILED' });
    expect(await d.listRequestTypes('acct-admin-1', '7/../x')).toEqual({
      ok: false,
      reason: 'FETCH_FAILED',
    });
    expect(jsm.actors).toHaveLength(0);
    jsm.desks = res(403);
    expect(await d.listServiceDesks('acct-admin-1')).toEqual({
      ok: false,
      reason: 'PERMISSION_DENIED',
    });
    jsm.types = res(200, { nope: 1 });
    expect(await d.listRequestTypes('acct-admin-1', '7')).toEqual({
      ok: false,
      reason: 'FETCH_FAILED',
    });
  });
});
