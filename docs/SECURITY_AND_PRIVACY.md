# Security and privacy

Controls are requirements from the master prompt. "Status" says whether it exists **today**.

| Control                                                                                                               | Status                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authorization enforced in backend services, never only in UI                                                          | **Built** - `requireEditor` / `requireAdmin` in every use case; UI only hides buttons (tests: `tests/security/authorization.test.ts`)             |
| Editor-group check server-side on every ARR / commercial read or write                                                | **Built** - group named in settings, membership read from Jira as the invoking user; **not run against a live site**                              |
| ARR omitted entirely (not masked) from responses for non-editors                                                      | **Built** - allowlist `toView`; also absent from history payloads, exposure, errors and logs (mutation-tested)                                    |
| Identity from Forge context only; never trust client account ids                                                      | **Built** - resolver passes `context.accountId`; payload identity/role fields are ignored; the authorizer answers only for the invoker            |
| Fail closed                                                                                                           | **Built** - no identity, unset editor group, Jira error or malformed Jira answer all mean "not an editor"; an admin-check error means "not admin" |
| Admin-only settings (editor group, time zone, currency, thresholds)                                                   | **Built** - Jira "Administer Jira" via `mypermissions`; bootstraps the editor group; every change audited                                         |
| `asUser` for reads that must honour Jira permissions; `asApp` only for app-owned writes after an explicit authz check | Identity lookups use `asUser`; Jira delivery reads and writes are Slice 3/4 (not connected)                                                       |
| Minimal OAuth scopes; only for implemented modules                                                                    | In effect: `read:jira-user`, `read:jira-work` only (no write scopes; contract-tested). Granular equivalents not used                              |
| No egress / no external services                                                                                      | Enforced by manifest contract test                                                                                                                |
| Untrusted input validated at the boundary; validators accept `unknown` and cannot throw on bad data                   | Built (domain + `api.ts` payload checks + row reader)                                                                                             |
| Append-only audit with actor, correlation id, before/after                                                            | **Built** - atomic with the change via the outbox ([ADR 0006](adr/0006-audit-outbox-no-transactions.md)); no UPDATE/DELETE path                   |
| No secrets in source; synthetic demo fixtures only                                                                    | In effect (`.gitignore` excludes `.env*`, keys)                                                                                                   |
| Logs never contain ARR, contract text, emails, notes or tokens; correlation ids                                       | **Built** - one logger drops sensitive keys; callers pass only ids/codes; SQL errors never forward the driver message                             |
| Money as integer minor units; overflow is an error                                                                    | Built (BIGINT travels as a string)                                                                                                                |

## Authorization model

| Role               | How it is decided (server side)                                                                        | Can                                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Reader             | Any signed-in Jira user who can open the app page                                                      | List/open commitments (operational fields only), see history type/actor/time, no ARR/payloads                                      |
| Commitment Editor  | Member of the Jira group stored in setting `editor_group` (name or id, case-insensitive)               | Everything a reader can, plus ARR, contract reference, notes, history payloads, create/edit/activate/renegotiate/waive/re-evaluate |
| Jira administrator | Holds the "Administer Jira" global permission (`GET /rest/api/3/mypermissions?permissions=ADMINISTER`) | Read/change settings (and so name the editor group)                                                                                |
| Customer (JSM)     | Reporter of the stored JSM request (Slice 6)                                                           | Confirm / report a gap on their own request only                                                                                   |

Until an administrator sets `editor_group`, **nobody** is an editor. Lookups use `asUser` for the invoking
user, `user/groups?accountId=` and `mypermissions`; scopes `read:jira-user`, `read:jira-work`. The
documentation for both endpoints was read on 2026-12-12; **neither has been called on a live site**, and
"Browse users and groups" being granted to ordinary users is an assumption (if it is not, every user is a
reader and the admin must widen that permission - the failure is closed, not open).

## Data classification

Commercial data (ARR, consequence, source reference, notes) is _restricted_: editors only. Operational
data (title, due date, status, linked issues) follows Jira permissions. Customer-facing JSM views show a
whitelisted projection (ADR 0004). Evaluations store compact input snapshots (issue keys/dates, no free text).

## Dependency posture

`npm audit --omit=dev` (2026-12-12): **15 vulnerabilities (7 moderate, 8 high), all transitive.**

- The 8 high trace to one advisory: `prosemirror-view` (paste handling XSS) via `@atlaskit/editor-prosemirror`
  -> `@atlaskit/adf-schema` -> `@forge/react` and `@forge/bridge` (our direct dependencies, the UI Kit runtime).
  Kept has **no rich-text editor and renders no ADF**; it uses only UI Kit primitives, so the vulnerable
  paste path is not reachable from our code. There is no fixed version we can adopt; `npm audit fix --force`
  would downgrade Forge packages across a major version. Decision: accepted and **tracked**, re-check on each
  Forge package bump.
- The 7 moderate are `glob`/`minimatch` and `cheerio`/`css-what` inside Forge tooling (`@forge/cli`,
  `@forge/manifest`), not bundled into the app.

Nothing is silenced (`npm audit` still reports them). No dependency was added for convenience: the new
runtime dependencies are exactly the Forge packages the platform requires (`@forge/api`, `@forge/resolver`,
`@forge/react`, `@forge/bridge`) and `react` (required by `@forge/react`), all pinned.

## Jira access (Stage 2)

- Link/search calls run **as the invoking user** (`asUser`), so Jira's permissions decide which issues an
  editor can link or see in the picker. A link to a hidden issue is `NOT_FOUND` (no reason is leaked).
- Delivery facts and the derived property are read/written **as the app** (`asApp`): a viewer of the ledger
  sees status, dates and slack derived from linked issues even for issues they cannot open themselves.
  No issue titles or fields are returned to non-editors; only the derived evaluation. Documented trade-off.
- Scopes: `read:jira-user`, `read:jira-work`, and **`write:jira-work`, used only to PUT/DELETE the
  `kept-commitments` property**. A manifest test pins the exact scope list and the set of write call sites.
- User text never reaches JQL unquoted (key match or an escaped quoted phrase); keys read from Jira are
  re-validated before being embedded in the children query; the `route` tag blocks path manipulation.
- Error bodies from Jira are discarded (they can echo data); only the status is kept. Logs carry ids only.

## Issue panel and simulation (Stage 3)

- The issue the panel reports on comes from the platform invocation context, validated server-side; a
  payload cannot choose it (tests: forged payload ids ignored, malformed or non-`jira:issueContext`
  contexts fail closed).
- The panel exposes the same data as the ledger to non-editors (status, dates, slack, explanation) and
  nothing from the Jira issue itself: no summary, description, assignee or comments. ARR, `exposedArr` and
  the simulation `exposure` are absent from non-editor responses. The Stage 2 trade-off stands: facts are
  read as the app, so a viewer sees the derived status of promises on issues they cannot open.
- `simulate-slip` cannot write: Proxy-guarded ports, world-snapshot equality and a static source check all
  fail the build if a write path appears. Errors and logs carry no issue data or ARR.

## Event pipeline (Stage 4)

- Trigger payloads are untrusted: validated and reduced to ids and field names; the event name comes from
  the manifest wiring. The inbox, queue messages and logs hold no ARR, titles, descriptions or users.
- Queue messages are identifier-only and re-validated by the consumer (`v:1`, hex fingerprint, UUID).
- **Comments are visible to everyone who can see the Jira issue**, not only Kept users. They contain the
  customer name, short reference (`K-…`), commitment title, status change, dates, the engine's explanation
  and next action, and the marker line. They never contain ARR. Review before enabling for sensitive
  customers; a configurable "no customer names in comments" switch is not built.
- Owner mentions use the stored account id only after it matches the Atlassian id pattern; anything else is
  abandoned (`INVALID_OWNER`) and audited.
- Loop safety: Kept writes only the `kept-commitments` property and comments, none of which are relevant
  fields; self-generated events with no relevant change are dropped.

## Demo environment (P0-3)

[ADR 0011](adr/0011-demo-environment-clock-and-safe-reset.md), [DEMO_SCENARIO.md](DEMO_SCENARIO.md).

- **Administrators only, fail closed.** `getDemoStatus`, `loadDemoData` and `resetDemoData` call
  `requireAdmin` first. `seedDemoScenario` checks again.
  - Editors, viewers, anonymous or malformed callers, and a Jira error are all refused.
  - A refused call writes nothing: no row, setting, lock or audit event.
  - Identity fields in the payload are ignored (`tests/security/demo-environment.test.ts`).
- **The client cannot forge "synthetic".**
  - `createCommitment` and the CSV import always store `is_synthetic = 0`. Tested with forged
    `isSynthetic`, `reference` and `id` fields.
  - The load ignores owners, ids and generations sent in the payload.
  - Reset takes no list of records: it decides from both server-side markers, never from names or titles.
- **Reset cannot delete genuine data.**
  - The SQL delete repeats `is_synthetic = 1` and requires an empty audit outbox.
  - The load refuses to run beside records it did not create.
  - Reset needs `{ confirm: true }` and a confirmation dialog.
  - Each removal is audited, with the real time and the administrator as actor.
- **Confidentiality is unchanged for demo rows.**
  - Viewers get no ARR for synthetic rows.
  - No response totals ARR.
  - Demo status and results carry references and counts only: no customer names and no amounts.
  - Tested on `listCommitments`, `getLedgerView`, `getRiskQueue` and `getDemoStatus`.
- **No global time manipulation.**
  - The demo clock is a setting that only `is_synthetic` rows use. Genuine records and all event
    timestamps use real time.
  - A static test fails the build if production code assigns `Date.now`, `globalThis.Date` or
    `Date.prototype`.
  - The banner "DEMO CLOCK — SYNTHETIC DATA ONLY" is shown to every user while the clock is on.
- **Not verified live:** the "Administer Jira" answer on a real site, and Forge SQL `DELETE` affected-row
  counts on TiDB.

## Module isolation and discovery (2026-12-18)

- **Each API function answers one Forge module** ([ADR 0020](adr/0020-module-aware-authorization.md)). The module is
  read from the Forge invocation context (`context.extension.type`), never from the payload. Portal functions answer
  only the JSM portal view, the two issue-panel functions only the issue panel, and everything else (including any
  future function) only the global page. A wrong or unknown module is refused before the handler runs and logged as
  `api.module_denied {fn, module}`. A portal customer who is also in the editor group still cannot reach the ledger,
  ARR or settings from the portal.
- **Discovery runs as the user** ([ADR 0019](adr/0019-auto-discovery.md)). The rules' JQL is sent to Jira as the
  editor who opens the inbox, so it lists only issues that editor can see. Rules are administrator-only and validated:
  labels, project keys and issue types are allow-listed and quoted; field ids must be `customfield_N` (the Jira due
  date can never be the contract date); extra JQL is at most 500 characters with balanced parentheses and no
  `ORDER BY`. Discovery logs only reason codes, never JQL, labels, customers or summaries. Rejection reasons are kept
  in the audit history, not in logs.
- **No invented commitment data.** An approval creates the commitment from what the editor confirms in the form;
  Kept pre-fills only mapped Jira fields and never ARR.
