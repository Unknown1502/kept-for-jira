# Application API and use cases (Slice 2)

One transport-neutral entry point, `handleApiRequest(deps, caller, name, payload)`
(`src/application/api.ts`), is called by the UI resolver (`src/functions/resolver.ts`). The UI calls it
through `@forge/bridge` `invoke(name, payload)`.

## Rules every call follows

- **Identity** is the Forge invocation context's `accountId`. It is passed as `caller`, never read from the
  payload. No identity, role, permission or "isEditor" field in a payload is ever consulted (tested).
- **No caller -> no access**, even to reads (`FORBIDDEN`).
- Payloads are `unknown` and shape-checked here (`id` string <= 64, `expectedRowVersion` integer >= 1).
  Business validation lives in the domain and returns `VALIDATION_FAILED` with the offending `field`.
- Responses are `{ ok: true, data }` or `{ ok: false, error: { code, message, field } }`. An unexpected
  exception becomes `INTERNAL` with a generic message; details go to the redacting logger only.
- Unknown function names (including `__proto__`, `constructor`) -> `UNKNOWN_FUNCTION`.

## Functions

| Function                                                                                         | Who                                | What                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------ | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `whoAmI`                                                                                         | any signed-in user                 | `isEditor`, `isAdmin`, display `currency`/`timeZone`, `demoClock` banner (or null). Used only to decide what to show.                                                          |
| `listCommitments` `{preset, ownerAccountId, customerKey, sortBy, direction, limit<=100, offset}` | any signed-in user                 | Deterministic order (sort key, then `id`). Editors also get `exposure`; ARR present only for editors.                                                                          |
| `getCommitment` `{id}`                                                                           | any signed-in user                 | Detail, active links, latest evaluation reason codes, history. ARR/description/contract ref and audit payloads: editors only.                                                  |
| `getAuditHistory` `{id, limit<=200}`                                                             | any signed-in user                 | Most recent events, oldest first, including a not-yet-copied outbox event. Non-editors: type, actor, time only.                                                                |
| `createCommitment` `{commitment}`                                                                | editor                             | Creates a DRAFT; audit `COMMITMENT_CREATED` with the row.                                                                                                                      |
| `updateCommitment` `{id, expectedRowVersion, patch, reason?}`                                    | editor                             | Edit. Changing the due date, grace days, ARR, title or customer of an open commitment is a renegotiation and needs a `reason`; the previous values stay in the audit `before`. |
| `activateCommitment` `{id, expectedRowVersion}`                                                  | editor                             | DRAFT -> ACTIVE, requests recompute.                                                                                                                                           |
| `renegotiateCommitment` `{id, expectedRowVersion, newDueDate, reason, newGraceDays?}`            | editor                             | Moves the date; reason mandatory; original date preserved in `before`.                                                                                                         |
| `waiveCommitment` `{id, expectedRowVersion, reason}`                                             | editor                             | Deactivates. **There is no archive/delete**: the domain has no archive state and history must survive, so waiving is the deactivation path (UI label "Waive").                 |
| `previewEvaluation` `{id}`                                                                       | editor                             | Read-only `evaluate()`; stores nothing, notifies nobody.                                                                                                                       |
| `reevaluateCommitment` `{id}`                                                                    | editor                             | Same idempotent pipeline as the sweep (`recomputeCommitment`).                                                                                                                 |
| `getSettings` / `updateSettings` `{settings}`                                                    | **Jira administrator**             | Editor group, time zone, currency, watch margin, unplanned window, vendor name, demo clock date. Audited (`SETTINGS_CHANGED`). Bootstraps the editor group.                    |
| `getAutomationStatus`                                                                            | **Jira administrator**             | Evidence-based status of each automation; counts and error codes only                                                                                                          |
| `getAcceptanceSetup` / `listServiceDesks` / `listRequestTypes`                                   | **Jira administrator**             | JSM service desk, request type and per-customer portal contact                                                                                                                 |
| `listProjects` / `searchIssues` `{query, projectKey?}`                                           | editor                             | Jira project and issue discovery for linking                                                                                                                                   |
| `getPortalAcceptance` / `confirmDelivery` / `reportGap`                                          | portal customer (own request only) | Allow-listed customer view; no ARR                                                                                                                                             |

Link/unlink exist as use cases (`linkIssue`, `unlinkIssue`) but are **not** exposed yet: resolving an issue
needs the Jira adapter (Slice 3). The detail screen shows existing links read-only.

### Linked work (Stage 2)

| Function                          | Who     | Notes                                                                                                                                     |
| --------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `searchIssues {query}`            | editors | 2-100 chars; runs in Jira as the caller; at most 10 results                                                                               |
| `linkIssue {id, issueKey, role?}` | editors | resolved as the caller; re-linking is a no-op; a different role is refused; audited via the redo log (ADR 0007); syncs the issue property |
| `unlinkIssue {id, issueId}`       | editors | soft removal; syncs/clears the issue property                                                                                             |

## Errors

`VALIDATION_FAILED`, `INVALID_TRANSITION`, `INVARIANT_VIOLATION`, `REASON_REQUIRED`, `IMMUTABLE_IN_STATE`,
`FORBIDDEN`, `NOT_FOUND`, `CONFLICT` (stale `expectedRowVersion` or an unsettled earlier audit event),
`DEPENDENCY_FAILED`, `INTERNAL`, `UNKNOWN_FUNCTION`.

## Authorization model

See [SECURITY_AND_PRIVACY.md](SECURITY_AND_PRIVACY.md). In short: editors = members of the Jira group an
administrator names in settings; admins = holders of the Jira "Administer Jira" permission; everyone else
who can open the app is a reader. Lookups run as the invoking user, answer only for that user, are
memoised per invocation, and **fail closed** (any error, an unset group or an unexpected response means
"not an editor").

## Audit

Every commitment change writes its audit event atomically with the change (ADR 0006): actor, commitment id,
type, `before`/`after` (including the original and the revised due date on renegotiation), timestamp,
correlation id, and the reason inside `after` where one is required. Failed, forbidden, invalid and
conflicting calls write nothing.

## Issue panel (Stage 3)

Both functions need the **host issue from the platform context** (see ADR 0008); otherwise `FORBIDDEN`.
Any signed-in user may call them (read-only, same visibility as the ledger); ARR is editors only.

| Function                         | Payload                                                                                                                                         | Returns                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getIssueContext`                | none (payload ignored)                                                                                                                          | `{ issueKey, commitments[], ranking: 'LEAST_SLACK_FIRST', closedCount, commitmentsTruncated, hostIssue{state,reason,isDone,openChildCount,childrenTruncated}, exposedArr? }`; each commitment `{ id, reference, customerName, title, dueDate, lifecycleState, role, status, forecastDate, slackDays, reasonCodes, explanation, nextAction, evidence, arr? }`                                    |
| `simulateSlip` (`simulate-slip`) | exactly one of `delayDays` (integer 0-365) or `deliveryDate` (`YYYY-MM-DD`, on/after the issue's current delivery date, at most 365 days later) | `{ simulation: 'NOT_SAVED', issueKey, delayDays, currentDeliveryDate, hypotheticalDeliveryDate, affectedCommitmentIds[], commitments[{ id, reference, customerName, title, dueDate, before{status,forecastDate,slackDays,explanation}, after{...,reasonCodes,nextAction}, statusChanged, slackChangeDays, arr? }], worsenedCount, explanation, exposure?{beforeMinor,afterMinor,changeMinor} }` |

- **Slack** = contractual date minus forecast date, in days, from the forecast engine: positive = forecast
  before the promise, `0` = on the day, negative = late (`-12` = 12 days late). `null` = unknown (never safe).
- **`arr`, `exposedArr`, `exposure` keys are absent (not null) for non-editors.**
- **Side effects: none.** Not a commitment, evaluation, audit event, outbox slot, entity property, Jira
  field, queue message, notification or lifecycle change; the result is not stored. Rovo's `simulate-slip`
  action (Stage 9) will call `simulateSlip` unchanged.
- Errors: `VALIDATION_FAILED` with `field` `delayDays` or `deliveryDate`; `FORBIDDEN` outside an issue.
