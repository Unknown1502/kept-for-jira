import { describe, expect, it } from 'vitest';

import {
  contactSettingKey,
  JSM_REQUEST_TYPE_KEY,
  JSM_SERVICE_DESK_KEY,
} from '../../../../src/application/acceptance-config';
import { DispatchTicket } from '../../../../src/application/dispatch-ticket';
import type {
  AcceptanceGateway,
  AcceptanceRequestInput,
  LogFields,
  SettingsRepository,
} from '../../../../src/application/ports';
import { parseSummaryMarker } from '../../../../src/domain/commitments/acceptance-marker';
import type {
  JiraActor,
  JiraGateway,
  JiraResponse,
  SearchRequest,
} from '../../../../src/infrastructure/jira/jira-gateway';
import { createJsmAcceptanceGateway } from '../../../../src/infrastructure/jsm/jsm-acceptance';
import { createJsmDirectory } from '../../../../src/infrastructure/jsm/jsm-directory';
import type { CreateRequestBody, JsmGateway } from '../../../../src/infrastructure/jsm/jsm-gateway';

const MARKER = 'ABCDEF012345';
const logged: { level: string; event: string; fields: LogFields }[] = [];
const logger = {
  info: (event: string, fields: LogFields) => logged.push({ level: 'info', event, fields }),
  warn: (event: string, fields: LogFields) => logged.push({ level: 'warn', event, fields }),
  error: (event: string, fields: LogFields) => logged.push({ level: 'error', event, fields }),
};
const slept: number[] = [];
const sleep = (ms: number): Promise<void> => {
  slept.push(ms);
  return Promise.resolve();
};
const res = (
  status: number,
  body: unknown = null,
  retryAfterSeconds: number | null = null,
): JiraResponse => ({
  status,
  body,
  retryAfterSeconds,
});

const CREATED_BODY = {
  issueId: '10500',
  issueKey: 'CARE-7',
  reporter: { accountId: 'acct-portal-1' },
};

class FakeJsm implements JsmGateway {
  created: CreateRequestBody[] = [];
  desks: JiraResponse = res(200, { values: [] });
  types: JiraResponse = res(200, { values: [] });
  /** Answers handed out in order; the last one repeats. */
  creates: (JiraResponse | Error)[] = [res(201, CREATED_BODY)];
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
    const next = this.creates[Math.min(this.created.length, this.creates.length) - 1];
    if (next === undefined) throw new Error('no answer queued');
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  }
}

class FakeJira {
  searches: { actor: JiraActor; request: SearchRequest }[] = [];
  reads: { actor: JiraActor; key: string; fields: readonly string[] }[] = [];
  search: JiraResponse | Error = res(200, { issues: [] });
  issue: JiraResponse | Error = res(404);
  searchIssues(actor: JiraActor, request: SearchRequest): Promise<JiraResponse> {
    this.searches.push({ actor, request });
    return this.search instanceof Error
      ? Promise.reject(this.search)
      : Promise.resolve(this.search);
  }
  getIssue(actor: JiraActor, key: string, fields: readonly string[]): Promise<JiraResponse> {
    this.reads.push({ actor, key, fields });
    return this.issue instanceof Error ? Promise.reject(this.issue) : Promise.resolve(this.issue);
  }
}

function settings(values: Record<string, string>, fail = false): SettingsRepository {
  return {
    get: (k: string) =>
      fail ? Promise.reject(new Error('sql down')) : Promise.resolve(values[k] ?? null),
  } as unknown as SettingsRepository;
}

const CONFIGURED = (): Record<string, string> => ({
  [JSM_SERVICE_DESK_KEY]: '7',
  [JSM_REQUEST_TYPE_KEY]: '31',
  [contactSettingKey('name:globex logistics')]: 'acct-portal-1',
});

const INPUT: AcceptanceRequestInput & { marker: string } = {
  commitmentId: 'c0ffee00-0000-4000-8000-000000000001',
  deliveryCycle: 1,
  title: 'Bulk CSV import of shipment manifests',
  dueDate: '2027-02-15' as never,
  deliveredOn: null,
  customerKey: 'name:globex logistics',
  marker: MARKER,
};

const ticket = (marker = MARKER): DispatchTicket => new DispatchTicket('acc-1', 'tok-1', marker, 1);

function build(
  values: Record<string, string> = CONFIGURED(),
  jsm = new FakeJsm(),
  jira = new FakeJira(),
  failSettings = false,
): { gateway: AcceptanceGateway; jsm: FakeJsm; jira: FakeJira } {
  const gateway = createJsmAcceptanceGateway({
    jsm,
    jira: jira as unknown as JiraGateway,
    settings: settings(values, failSettings),
    sleep,
    logger,
  });
  return { gateway, jsm, jira };
}

const hit = (over: Record<string, unknown> = {}, fields: Record<string, unknown> = {}) => ({
  id: '10444',
  key: 'CARE-3',
  fields: {
    summary: `Please confirm delivery: x [KEPT-${MARKER}-C1]`,
    reporter: { accountId: 'acct-portal-1', accountType: 'customer' },
    creator: { accountId: 'app-kept', accountType: 'app' },
    created: '2026-12-19T10:00:00.000+0530',
    ...fields,
  },
  ...over,
});

describe('JSM acceptance gateway: preflight', () => {
  it('is ok when all three settings are complete, and makes no HTTP call', async () => {
    const { gateway, jsm, jira } = build();
    expect(await gateway.preflight({ customerKey: INPUT.customerKey })).toEqual({ ok: true });
    expect(jsm.created).toHaveLength(0);
    expect(jira.searches).toHaveLength(0);
  });

  it.each([
    [JSM_SERVICE_DESK_KEY, 'SERVICE_DESK'],
    [JSM_REQUEST_TYPE_KEY, 'REQUEST_TYPE'],
    [contactSettingKey('name:globex logistics'), 'CUSTOMER_CONTACT'],
  ])('says what is missing when %s is empty', async (key, missing) => {
    const { gateway, jsm } = build({ ...CONFIGURED(), [key]: '' });
    expect(await gateway.preflight({ customerKey: INPUT.customerKey })).toEqual({
      ok: false,
      missing,
    });
    expect(jsm.created).toHaveLength(0);
  });

  it('treats a malformed id as missing before it can reach a URL', async () => {
    const { gateway } = build({ ...CONFIGURED(), [JSM_SERVICE_DESK_KEY]: '7/../../x' });
    expect(await gateway.preflight({ customerKey: INPUT.customerKey })).toEqual({
      ok: false,
      missing: 'SERVICE_DESK',
    });
  });

  it('rejects (and so proves nothing) when the settings cannot be read', async () => {
    const { gateway } = build(CONFIGURED(), new FakeJsm(), new FakeJira(), true);
    await expect(gateway.preflight({ customerKey: INPUT.customerKey })).rejects.toThrow('sql down');
  });
});

describe('JSM acceptance gateway: dispatch', () => {
  it('sends ONE create for the mapped customer and returns its key, id and reporter', async () => {
    const { gateway, jsm } = build();
    expect(await gateway.dispatch(ticket(), INPUT)).toEqual({
      kind: 'CREATED',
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
    expect(body.summary).toBe(
      `Please confirm delivery: Bulk CSV import of shipment manifests [KEPT-${MARKER}-C1]`,
    );
  });

  it('never looks anything up before creating (there is no find-then-create)', async () => {
    const { gateway, jira } = build();
    await gateway.dispatch(ticket(), INPUT);
    expect(jira.searches).toHaveLength(0);
    expect(jira.reads).toHaveLength(0);
  });

  it('puts only an allow-list in the customer-visible request (no ARR, forecast, owner or key)', async () => {
    const { gateway, jsm } = build();
    await gateway.dispatch(ticket(), INPUT);
    expect(JSON.stringify(jsm.created[0])).not.toMatch(
      /arr|forecast|slack|owner|consequence|PLAT-/i,
    );
  });

  it('keeps the marker as the final, parseable group even for a huge title and a large cycle', async () => {
    const { gateway, jsm } = build();
    await gateway.dispatch(ticket(), {
      ...INPUT,
      deliveryCycle: 999_999,
      title: `${'x'.repeat(400)}\n\n  [KEPT-111111111111-C1]  tail`,
    });
    const summary = (jsm.created[0] as CreateRequestBody).summary;
    expect(summary.length).toBeLessThanOrEqual(240);
    expect(summary).not.toMatch(/\n/);
    expect(parseSummaryMarker(summary)).toEqual({ marker: MARKER, cycle: 999_999 });
  });

  it('refuses a ticket whose marker is not the input marker or not a marker, sending nothing', async () => {
    const { gateway, jsm } = build();
    expect(await gateway.dispatch(ticket('FFFFFFFFFFFF'), INPUT)).toEqual({
      kind: 'REFUSED',
      status: 0,
      code: 'BAD_MARKER',
    });
    expect(
      await gateway.dispatch(ticket('not-a-marker'), { ...INPUT, marker: 'not-a-marker' }),
    ).toMatchObject({ kind: 'REFUSED', code: 'BAD_MARKER' });
    expect(jsm.created).toHaveLength(0);
  });

  it('settings that vanished after the fence are a certain "nothing sent", not an unknown', async () => {
    const { gateway, jsm } = build({ ...CONFIGURED(), [JSM_REQUEST_TYPE_KEY]: '' });
    expect(await gateway.dispatch(ticket(), INPUT)).toEqual({
      kind: 'REFUSED',
      status: 0,
      code: 'NOT_CONFIGURED_REQUEST_TYPE',
    });
    expect(jsm.created).toHaveLength(0);
  });

  it('an unreadable settings store after the fence is also a certain "nothing sent"', async () => {
    const { gateway, jsm } = build(CONFIGURED(), new FakeJsm(), new FakeJira(), true);
    expect(await gateway.dispatch(ticket(), INPUT)).toEqual({
      kind: 'REFUSED',
      status: 0,
      code: 'SETTINGS_UNREADABLE',
    });
    expect(jsm.created).toHaveLength(0);
  });

  it.each([400, 401, 403, 404, 422])(
    'HTTP %i is an authoritative refusal: REFUSED, one POST, never re-sent',
    async (status) => {
      const { gateway, jsm } = build();
      jsm.creates = [res(status, { message: 'customer ada@example.com ARR 90000 forbidden' })];
      expect(await gateway.dispatch(ticket(), INPUT)).toEqual({
        kind: 'REFUSED',
        status,
        code: `HTTP_${String(status)}`,
      });
      expect(jsm.created).toHaveLength(1);
    },
  );

  it('HTTP 429 is re-sent by the owner only, twice at most, then REFUSED', async () => {
    slept.length = 0;
    const { gateway, jsm } = build();
    jsm.creates = [res(429, null, 2)];
    expect(await gateway.dispatch(ticket(), INPUT)).toEqual({
      kind: 'REFUSED',
      status: 429,
      code: 'HTTP_429',
    });
    expect(jsm.created).toHaveLength(3);
    expect(slept).toEqual([2000, 2000]);
  });

  it('caps the wait after a 429 at five seconds', async () => {
    slept.length = 0;
    const { gateway, jsm } = build();
    jsm.creates = [res(429, null, 600)];
    await gateway.dispatch(ticket(), INPUT);
    expect(Math.max(...slept)).toBe(5000);
  });

  it('a 429 followed by a 201 is CREATED after exactly two POSTs', async () => {
    const { gateway, jsm } = build();
    jsm.creates = [res(429), res(201, CREATED_BODY)];
    expect(await gateway.dispatch(ticket(), INPUT)).toMatchObject({
      kind: 'CREATED',
      requestKey: 'CARE-7',
    });
    expect(jsm.created).toHaveLength(2);
  });

  it.each([202, 204, 301, 408, 409, 418, 500, 502, 503, 504])(
    'HTTP %i is UNKNOWN (the request may exist) and is never sent again, a 503 included',
    async (status) => {
      const { gateway, jsm } = build();
      jsm.creates = [res(status, { issueKey: 'CARE-9', issueId: '1' })];
      expect(await gateway.dispatch(ticket(), INPUT)).toEqual({
        kind: 'UNKNOWN',
        code: `HTTP_${String(status)}`,
      });
      expect(jsm.created).toHaveLength(1);
    },
  );

  it('a network error is UNKNOWN, with one POST', async () => {
    const { gateway, jsm } = build();
    jsm.creates = [new Error('socket hang up with ada@example.com')];
    expect(await gateway.dispatch(ticket(), INPUT)).toEqual({ kind: 'UNKNOWN', code: 'NETWORK' });
    expect(jsm.created).toHaveLength(1);
  });

  it('a network error on the re-send after a 429 is UNKNOWN too', async () => {
    const { gateway, jsm } = build();
    jsm.creates = [res(429), new Error('timeout')];
    expect(await gateway.dispatch(ticket(), INPUT)).toEqual({ kind: 'UNKNOWN', code: 'NETWORK' });
    expect(jsm.created).toHaveLength(2);
  });

  it.each([
    ['an unreadable body', res(201, null)],
    ['a body with no key', res(201, { issueId: '1' })],
    ['a key that is not a key', res(201, { issueKey: 'x/../y', issueId: '1' })],
    ['an id that is not an id', res(200, { issueKey: 'CARE-7', issueId: 'abc' })],
    ['an array body', res(201, [CREATED_BODY])],
  ])(
    'a 2xx with %s is UNKNOWN NO_KEY: a request exists but cannot be identified',
    async (_n, answer) => {
      const { gateway, jsm } = build();
      jsm.creates = [answer];
      expect(await gateway.dispatch(ticket(), INPUT)).toEqual({ kind: 'UNKNOWN', code: 'NO_KEY' });
      expect(jsm.created).toHaveLength(1);
    },
  );

  it('falls back to the mapped contact when JSM does not echo the reporter, and takes a numeric id', async () => {
    const { gateway, jsm } = build();
    jsm.creates = [res(201, { issueId: 10500, issueKey: 'CARE-7' })];
    expect(await gateway.dispatch(ticket(), INPUT)).toEqual({
      kind: 'CREATED',
      requestKey: 'CARE-7',
      requestId: '10500',
      reporterAccountId: 'acct-portal-1',
    });
  });

  it.each([
    ['Unauthorized; scope does not match', 'SCOPE_MISMATCH'],
    ['User does not have permission to create requests', 'NO_PERMISSION'],
    [
      "You can't raise a request on behalf of this user because they need the customer role on your site",
      'CONTACT_NOT_CUSTOMER',
    ],
    ['customer ada@example.com ARR 90000 is odd', null],
  ] as const)('logs a refusal as a closed class only (%s -> %s)', async (text, reason) => {
    logged.length = 0;
    const { gateway, jsm } = build();
    jsm.creates = [res(401, { message: text })];
    await gateway.dispatch(ticket(), INPUT);
    const line = logged.find((l) => l.event === 'acceptance.dispatch_refused');
    expect(line?.fields).toMatchObject({ httpStatus: 401, reason });
    expect(JSON.stringify(logged)).not.toMatch(/ada@|ARR|90000|Unauthorized/);
  });

  it('never logs an error message or body for a network failure', async () => {
    logged.length = 0;
    const { gateway, jsm } = build();
    jsm.creates = [new Error('connect ECONNRESET for ada@example.com')];
    await gateway.dispatch(ticket(), INPUT);
    expect(JSON.stringify(logged)).not.toMatch(/ada@|ECONNRESET/);
  });
});

describe('JSM acceptance gateway: lookup (JQL on the marker)', () => {
  it('searches as the app for exactly the marker token and maps each hit', async () => {
    const jira = new FakeJira();
    jira.search = res(200, { issues: [hit()] });
    const { gateway } = build(CONFIGURED(), new FakeJsm(), jira);
    expect(await gateway.lookup({ marker: MARKER, deliveryCycle: 1 })).toEqual({
      kind: 'FOUND',
      candidates: [
        {
          requestKey: 'CARE-3',
          requestId: '10444',
          summary: `Please confirm delivery: x [KEPT-${MARKER}-C1]`,
          reporterAccountId: 'acct-portal-1',
          creatorIsApp: true,
          createdAt: '2026-12-19T04:30:00.000Z',
        },
      ],
    });
    expect(jira.searches).toHaveLength(1);
    expect(jira.searches[0]?.actor).toBe('app');
    expect(jira.searches[0]?.request.jql).toBe(`summary ~ "\\"KEPT-${MARKER}-C1\\""`);
    expect(jira.searches[0]?.request.fields).toEqual(['summary', 'reporter', 'creator', 'created']);
  });

  it('an empty result is FOUND with no candidates (evidence, never proof of absence)', async () => {
    const { gateway } = build();
    expect(await gateway.lookup({ marker: MARKER, deliveryCycle: 1 })).toEqual({
      kind: 'FOUND',
      candidates: [],
    });
  });

  it('degrades unknown identity to null/false so the strict predicate can only get stricter', async () => {
    const jira = new FakeJira();
    jira.search = res(200, {
      issues: [
        hit(
          {},
          {
            reporter: null,
            creator: { accountId: 'u1', accountType: 'atlassian' },
            created: 'soon',
          },
        ),
      ],
    });
    const { gateway } = build(CONFIGURED(), new FakeJsm(), jira);
    const found = await gateway.lookup({ marker: MARKER, deliveryCycle: 1 });
    expect(found).toMatchObject({
      kind: 'FOUND',
      candidates: [{ reporterAccountId: null, creatorIsApp: false, createdAt: null }],
    });
  });

  it.each([
    ['an issue without a key', { issues: [hit({ key: undefined })] }],
    ['an issue without an id', { issues: [hit({ id: undefined })] }],
    ['an issue with a hostile key', { issues: [hit({ key: 'CARE-1/../x' })] }],
    ['an issue without a summary', { issues: [hit({}, { summary: undefined })] }],
    ['one unreadable entry among good ones', { issues: [hit(), 'garbage'] }],
    ['no issues array', { total: 0 }],
  ])('fails closed on %s (it could be the request we look for)', async (_n, body) => {
    const jira = new FakeJira();
    jira.search = res(200, body);
    const { gateway } = build(CONFIGURED(), new FakeJsm(), jira);
    expect(await gateway.lookup({ marker: MARKER, deliveryCycle: 1 })).toEqual({
      kind: 'FAILED',
      code: 'MALFORMED',
    });
  });

  it('reports a failed search with its status only', async () => {
    const jira = new FakeJira();
    jira.search = res(403, { message: 'ada@example.com' });
    const { gateway } = build(CONFIGURED(), new FakeJsm(), jira);
    expect(await gateway.lookup({ marker: MARKER, deliveryCycle: 1 })).toEqual({
      kind: 'FAILED',
      code: 'HTTP_403',
    });
  });

  it('retries the read-only search on 503 (a lookup is safe to repeat), then reports it', async () => {
    const jira = new FakeJira();
    jira.search = res(503);
    const { gateway } = build(CONFIGURED(), new FakeJsm(), jira);
    expect(await gateway.lookup({ marker: MARKER, deliveryCycle: 1 })).toEqual({
      kind: 'FAILED',
      code: 'HTTP_503',
    });
    expect(jira.searches).toHaveLength(3);
  });

  it('a thrown search is FAILED NETWORK', async () => {
    const jira = new FakeJira();
    jira.search = new Error('boom');
    const { gateway } = build(CONFIGURED(), new FakeJsm(), jira);
    expect(await gateway.lookup({ marker: MARKER, deliveryCycle: 1 })).toEqual({
      kind: 'FAILED',
      code: 'NETWORK',
    });
  });

  it('refuses a bad marker or cycle without searching', async () => {
    const { gateway, jira } = build();
    expect(await gateway.lookup({ marker: 'abc', deliveryCycle: 1 })).toEqual({
      kind: 'FAILED',
      code: 'BAD_MARKER',
    });
    expect(await gateway.lookup({ marker: MARKER, deliveryCycle: 0 })).toEqual({
      kind: 'FAILED',
      code: 'BAD_MARKER',
    });
    expect(jira.searches).toHaveLength(0);
  });
});

describe('JSM acceptance gateway: readRequest', () => {
  it('reads one request as the app and maps it like a lookup hit', async () => {
    const jira = new FakeJira();
    jira.issue = res(200, hit());
    const { gateway } = build(CONFIGURED(), new FakeJsm(), jira);
    expect(await gateway.readRequest('CARE-3')).toMatchObject({
      kind: 'FOUND',
      candidate: { requestKey: 'CARE-3', reporterAccountId: 'acct-portal-1', creatorIsApp: true },
    });
    expect(jira.reads[0]).toMatchObject({ actor: 'app', key: 'CARE-3' });
  });

  it('answers NOT_FOUND for 404 and for a key that is not a key, without calling Jira for the latter', async () => {
    const { gateway, jira } = build();
    expect(await gateway.readRequest('CARE-404')).toEqual({ kind: 'NOT_FOUND' });
    const reads = jira.reads.length;
    expect(await gateway.readRequest('CARE-1/../../x')).toEqual({ kind: 'NOT_FOUND' });
    expect(await gateway.readRequest('')).toEqual({ kind: 'NOT_FOUND' });
    expect(jira.reads).toHaveLength(reads);
  });

  it('reports other failures and unreadable bodies as FAILED', async () => {
    const jira = new FakeJira();
    const { gateway } = build(CONFIGURED(), new FakeJsm(), jira);
    jira.issue = res(500);
    expect(await gateway.readRequest('CARE-3')).toEqual({ kind: 'FAILED', code: 'HTTP_500' });
    jira.issue = res(200, { id: '1' });
    expect(await gateway.readRequest('CARE-3')).toEqual({ kind: 'FAILED', code: 'MALFORMED' });
    jira.issue = new Error('x');
    expect(await gateway.readRequest('CARE-3')).toEqual({ kind: 'FAILED', code: 'NETWORK' });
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
