# Kept — Customer Commitment Intelligence Platform for Jira

**Customer promises. Delivery evidence. Accountability.**

Promise → Delivery Evidence → Forecast Risk → Customer Acceptance → Accountability

Every promise to a customer, tracked against the work that keeps it. Kept is a Forge-only app for Jira and
Jira Service Management. It records customer commitments, evaluates each one against live Jira delivery
facts with a deterministic forecast engine, and closes the loop with an explicit customer acceptance
through a JSM portal panel.

> **Status in one paragraph.** Kept is built for real Jira data and has been deployed and exercised on a
> Forge **development** site only. Staging and production have not received this work. The J3 acceptance
> dispatch design ([ADR 0023](docs/adr/0023-acceptance-request-claim-fence-and-unknown-outcome.md)) has
> **passed its live development verification** (every row L0 to L5 of the ADR's live table, each as one observed
> run): concurrency, three crash points, Editor recovery and, after a fix, the forced marker collision each passed
> once on the development site; the clean-build check (L5) passed 8 of 8 assertions (the arm-record row was read
> directly on 2026-12-21 through the Developer Console) and was re-checked after the last restore; the search-index
> lag probes (D5) ran on 2026-12-21 (10 of 10 probes visible on the first poll); the SQL-failure crash point of L3
> (`AFTER_SEND_RECORD_FAILS`) passed once on 2026-12-21 (one request, no second POST, recovered after the lease);
> and the ADR's L4 paths also ran live on 2026-12-21: a refused request was resolved and retried by an Editor
> (one new request), and an unknown request was linked by an Editor (no extra request). The ADR's status line
> now records that result for the development site only; staging and production have not been verified and
> nothing has been deployed there. A scripted browser regression on an
> Editor account (95 checks, 2026-12-20) passed with no functional defect reproduced; Viewer-role QA is still blocked. A recorded demo exists outside this repository (see
> [Demo and hackathon submission](#demo-and-hackathon-submission)). See
> [Current implementation status](#current-implementation-status) for the exact breakdown.

Documentation: [Product spec](docs/PRODUCT_SPEC.md) · [Architecture](docs/ARCHITECTURE.md) · [Data model](docs/DATA_MODEL.md) ·
[Forecast model](docs/FORECAST_MODEL.md) · [Security and privacy](docs/SECURITY_AND_PRIVACY.md) ·
[Threat model](docs/THREAT_MODEL.md) · [API and use cases](docs/API_USE_CASES.md) · [Test plan](docs/TEST_PLAN.md) ·
[Local development](docs/LOCAL_DEVELOPMENT.md) · [Test fixture scenario](docs/DEMO_SCENARIO.md) ·
[Platform verification](docs/platform/ATLASSIAN_VERIFICATION.md) · [Implementation checklist](docs/IMPLEMENTATION_CHECKLIST.md) ·
[ADRs](docs/adr/).

## Contents

- [Product overview](#product-overview)
- [Problem and solution](#problem-and-solution)
- [Core capabilities](#core-capabilities)
- [Key concepts](#key-concepts)
- [Architecture overview](#architecture-overview)
- [System workflows](#system-workflows)
- [Security and authorization](#security-and-authorization)
- [Data and integration boundaries](#data-and-integration-boundaries)
- [Reliability and failure handling](#reliability-and-failure-handling)
- [Technology stack](#technology-stack)
- [Installation and development setup](#installation-and-development-setup)
- [Testing and verification](#testing-and-verification)
- [Current implementation status](#current-implementation-status)
- [Known limitations](#known-limitations)
- [Roadmap](#roadmap)
- [Demo and hackathon submission](#demo-and-hackathon-submission)
- [Contributing](#contributing)
- [License](#license)

## Product overview

Kept gives account, delivery and customer-success teams one ledger of the promises made to customers: what
was promised, by which contractual date, which Jira work delivers it, and whether the customer has agreed it
was delivered. It runs entirely inside Atlassian's Forge platform: no external servers, no external
services and no LLM calls in the core.

Where it lives in Jira:

| Surface                               | Forge module                                                  | Audience                            |
| ------------------------------------- | ------------------------------------------------------------- | ----------------------------------- |
| Kept page: Commitments and Risk views | `jira:globalPage`                                             | Jira users (Viewer, Editor, admin)  |
| Customer commitments on an issue      | `jira:issueContext` (new Jira issue view only)                | Jira users                          |
| Delivery confirmation on a request    | `jiraServiceManagement:portalRequestDetail`                   | The portal customer of that request |
| Searchable index on issues            | `jira:entityProperty` (`keptActive`, `keptDue`, `keptStatus`) | JQL users                           |

All three UI surfaces are served by one Forge Custom UI bundle
([ADR 0014](docs/adr/0014-custom-ui-frontend.md)). There is no demo mode: a fresh install shows empty states
and works only on the site's own data ([ADR 0015](docs/adr/0015-real-product-no-demo-jsm-acceptance-automation-status.md)).

### The commitment chain

| Step                | What Kept does                                                                                                                                      | Where you see it                           |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Promise             | Records the customer promise with a date-only contract date, an owner and an optional ARR figure (Editor-only)                                      | Ledger, commitment detail                  |
| Delivery evidence   | Reads the linked Jira issues (status, resolution, due dates, releases, open children) and flags weak or stale evidence                              | Detail, evidence quality, Dependencies     |
| Forecast risk       | `evaluateCommitment` produces the forecast date, the Promise Delta and the status; missing or stale facts give `UNKNOWN`, never green               | Ledger, Risk queue, Promise Protection     |
| Customer acceptance | Jira `Done` moves the commitment to _Delivered, pending acceptance_; only the customer's confirmation on their own JSM request makes it _Fulfilled_ | Portal panel on the customer's JSM request |
| Accountability      | Append-only audit trail and an ARR-free Proof Pack that can be printed                                                                              | Detail history, Proof Pack                 |

## Problem and solution

**The problem.** Promises to customers live in contracts, emails and people's heads, while the work that
delivers them lives in Jira. Two things go wrong: nobody sees early that a promised date is slipping, and
"the Jira issue is Done" gets mistaken for "the customer received what we promised".

**What Kept does about it.**

- It links each commitment to Jira issues and computes a **forecast delivery date** from Jira facts.
- It shows the **Promise Delta**, the distance between the contractual date and that forecast, so slippage is
  visible before the date is missed.
- It treats **delivery** and **acceptance** as different events. Jira `Done` moves a commitment to
  _Delivered, pending acceptance_. Only the customer's confirmation, given on their own JSM request, makes it
  _Fulfilled_.
- It keeps an append-only audit trail and produces an ARR-free Proof Pack.

## Core capabilities

| Capability                                                     | What it does                                                                                                              | Reference                                                                                                                                   |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Commitment ledger and detail                                   | Create, edit, activate, waive and renegotiate commitments; link Jira issues as primary or supporting; full audit history  | [Product spec](docs/PRODUCT_SPEC.md)                                                                                                        |
| Forecast engine                                                | One implementation, `evaluateCommitment`: explicit dates plus a throughput simulation, explainable and reproducible       | [Forecast model](docs/FORECAST_MODEL.md), [ADR 0003](docs/adr/0003-forecast-model.md)                                                       |
| Event-driven recomputation                                     | Jira issue and version events are stored, queued and re-evaluated; a daily sweep repairs anything missed                  | [ADR 0005](docs/adr/0005-recompute-pipeline.md), [ADR 0009](docs/adr/0009-event-pipeline-and-notification-outbox.md)                        |
| Risk queue and Promise Protection                              | Ranked attention list with recommended actions                                                                            | [ADR 0016](docs/adr/0016-promise-protection-center.md)                                                                                      |
| Issue panel with what-if                                       | Commitments that depend on an issue, and a pure what-if "what if this slips N days" simulation                            | [ADR 0008](docs/adr/0008-issue-panel-host-identity-and-pure-simulation.md)                                                                  |
| Customer acceptance through JSM                                | Kept raises a delivery-confirmation request for the mapped portal customer; the customer confirms or reports a gap        | [ADR 0004](docs/adr/0004-portal-acceptance-security.md), [ADR 0015](docs/adr/0015-real-product-no-demo-jsm-acceptance-automation-status.md) |
| Gap hold and redelivery                                        | A reported gap holds the commitment open until the work is genuinely delivered again                                      | [ADR 0022](docs/adr/0022-gap-reported-hold-until-redelivery.md)                                                                             |
| Safe acceptance dispatch (J3)                                  | Claim, lease and fence so concurrent workers cannot both create a request; ambiguous outcomes are reconciled by an Editor | [ADR 0023](docs/adr/0023-acceptance-request-claim-fence-and-unknown-outcome.md)                                                             |
| Proof Pack                                                     | Printable, allow-listed evidence report with no ARR                                                                       | [ADR 0017](docs/adr/0017-proof-pack.md)                                                                                                     |
| Dependencies, evidence quality, forecast drift, release impact | Supporting views over the same evaluation output                                                                          | [ADR 0018](docs/adr/0018-dependency-table.md)                                                                                               |
| Discovery                                                      | Jira issues suggested by administrator rules and approved by an Editor, on demand                                         | [ADR 0019](docs/adr/0019-auto-discovery.md)                                                                                                 |
| CSV import and export                                          | Template, validation and review before commit; ledger export                                                              | [API use cases](docs/API_USE_CASES.md)                                                                                                      |
| Automation Center                                              | Administrator view that reports only what each automation has actually done, derived from stored evidence                 | [ADR 0015](docs/adr/0015-real-product-no-demo-jsm-acceptance-automation-status.md)                                                          |
| Keyboard shortcuts, Jira dark theme                            | Accessible shortcut layer with a help dialog; the UI follows Jira's theme tokens                                          | [Implementation checklist](docs/IMPLEMENTATION_CHECKLIST.md)                                                                                |

## Key concepts

| Concept                    | Meaning                                                                                                                                                                                |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Commitment                 | A promise to one customer with a contractual date (date-only). ARR is optional, stored in integer minor units, and Editor-only.                                                        |
| Primary / supporting issue | Linked Jira issues. Delivery requires every **primary** issue to be Done; supporting issues add context only.                                                                          |
| Forecast date              | The latest of the explicit dates (open primary due dates, release dates, open children) and the throughput simulation's 85th percentile, clamped to today.                             |
| **Promise Delta**          | **Contract date − forecast date**, in days. **Positive = spare days; negative = late.**                                                                                                |
| Forecast status            | `DELIVERED`, `BREACHED`, `AT_RISK`, `WATCH`, `ON_TRACK`, `UNPLANNED` or `UNKNOWN`. Missing, stale or partial facts give `UNKNOWN`, never green. Only `evaluateCommitment` computes it. |
| Lifecycle state            | `DRAFT`, `ACTIVE`, `DELIVERED_PENDING_ACCEPTANCE`, `FULFILLED`, `WAIVED`. Independent of the forecast status.                                                                          |
| Delivery cycle             | Starts at 1. A reported gap starts the next cycle. Each cycle has at most one acceptance row.                                                                                          |
| Acceptance                 | The customer's answer on their own JSM request: confirm delivery, or report a gap with a reason. A separate business event from Jira completion.                                       |
| Request marker             | A random 12-hex identifier per dispatch attempt, embedded in the JSM request summary so a request can be found again after an ambiguous result.                                        |

Contractual dates are date-only, instants are UTC, and money is integer minor units. See the
[forecast model](docs/FORECAST_MODEL.md) and [data model](docs/DATA_MODEL.md).

## Architecture overview

Kept follows a layered design enforced by ESLint import rules (see [AGENTS.md](AGENTS.md)): `domain` is pure,
`application` holds use cases and ports, and only `infrastructure/` and `functions/` import Forge packages.

### Diagram 1: System architecture

One resolver serves three UI modules. Jira events and the daily trigger never call Jira directly from the
trigger handlers: they store, queue and hand over to the application layer. Forge SQL is the source of truth;
the Jira entity property is a derived index.

```mermaid
flowchart LR
  subgraph JiraSite["Jira site"]
    GP["Global page: Commitments and Risk"]
    IP["Issue panel: Customer commitments"]
    JI["Jira issues, versions, entity property"]
    EV["Jira events: issue updated or deleted, version events"]
  end
  subgraph JsmSite["Jira Service Management"]
    PR["Portal request: Delivery confirmation panel"]
    DESK["Service desk and request type chosen by an admin"]
  end
  subgraph KeptApp["Kept (Forge app, no external egress)"]
    UI["Custom UI bundle (React)"]
    RES["kept-resolver: module-aware API"]
    APP["Application layer: use cases and ports"]
    DOM["Domain: lifecycle, evaluateCommitment, audit"]
    ADP["Infrastructure adapters: Forge SQL, Jira, JSM"]
    SQL[("Forge SQL: source of truth")]
    TRG["Event triggers: store, then queue"]
    Q["recompute-queue"]
    WRK["recompute-run consumer"]
    SCH["Daily scheduled trigger"]
    MIG["schema-migration-queue and migration-run"]
  end
  GP --> UI
  IP --> UI
  PR --> UI
  UI -->|"invoke"| RES
  RES --> APP
  APP --> DOM
  APP --> ADP
  ADP --> SQL
  ADP -->|"REST as user or as app"| JI
  ADP -->|"raise request as app"| DESK
  DESK --> PR
  EV --> TRG
  TRG --> SQL
  TRG --> Q
  Q --> WRK
  WRK --> APP
  SCH -->|"sweep and reconciliation"| APP
  SCH -->|"re-enqueue migration"| MIG
  MIG --> SQL
```

### Layers

| Layer                | Responsibility                                                                                                           | Rule                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| `src/domain`         | Commitment rules and lifecycle, forecast engine, audit event types                                                       | No Forge, no `node:*`, no clock or randomness (injected)   |
| `src/application`    | Use cases, ports, authorization, redaction, recompute, sweep, acceptance, discovery, settings, the transport-neutral API | Never imports adapters or Forge                            |
| `src/infrastructure` | Forge SQL repositories and migrations, Jira and JSM gateways, queue publisher                                            | The only place that touches Forge APIs besides `functions` |
| `src/functions`      | Forge handlers: resolver, Jira event triggers, queue consumers, scheduled trigger, composition root (`deps.ts`)          | Parse, call one use case, map errors; no business logic    |
| `src/frontend`       | Custom UI: ledger, detail, risk, issue panel, portal panel, settings                                                     | Never computes a status or a permission                    |

The other architecture documents are [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (it predates the Custom UI
decision: where it still says UI Kit, [ADR 0014](docs/adr/0014-custom-ui-frontend.md) applies) and
[docs/DATA_MODEL.md](docs/DATA_MODEL.md).

## System workflows

### Diagram 2: Commitment lifecycle

A Jira issue turning Done never fulfils a commitment. The only path to `FULFILLED` runs through the customer's
confirmation. `FULFILLED` and `WAIVED` are terminal. A waive needs a reason.

```mermaid
stateDiagram-v2
  [*] --> DRAFT: create
  DRAFT --> ACTIVE: activate
  DRAFT --> WAIVED: waive with reason
  ACTIVE --> DELIVERED_PENDING_ACCEPTANCE: every primary issue is Done
  ACTIVE --> WAIVED: waive with reason
  DELIVERED_PENDING_ACCEPTANCE --> FULFILLED: customer confirms
  DELIVERED_PENDING_ACCEPTANCE --> ACTIVE: customer reports a gap, next cycle
  DELIVERED_PENDING_ACCEPTANCE --> ACTIVE: Jira work reopened before any request exists
  DELIVERED_PENDING_ACCEPTANCE --> WAIVED: waive with reason
  FULFILLED --> [*]
  WAIVED --> [*]
```

The domain state machine also defines an `ALTERNATIVE_CONFIRMATION` transition (an Editor-governed path with a
mandatory reason). No API function invokes it today, so it is **not** a shipped capability and is left out of
the diagram. Once an acceptance request may exist (claimed, dispatched, unknown, refused or requested), delivery
is never silently revoked.

### Diagram 3: Customer acceptance workflow

Delivery detection and request creation are system actions. The customer's answer is the only event that
fulfils the commitment or reopens it. The request is raised by the app on behalf of the portal customer that an
administrator mapped to the Kept customer.

```mermaid
sequenceDiagram
  autonumber
  participant Ed as Editor
  participant Jira as Jira issues
  participant Kept as Kept
  participant DB as Forge SQL
  participant JSM as JSM service desk
  participant Cu as Portal customer
  Ed->>Kept: Activate commitment with linked primary issues
  Jira-->>Kept: Issue updated event, stored and queued
  Kept->>Jira: Read delivery facts as the app
  alt Every primary issue is Done
    Kept->>DB: Lifecycle becomes DELIVERED_PENDING_ACCEPTANCE, audit DELIVERY_DETECTED
    Kept->>DB: Create acceptance row PENDING_REQUEST, one per commitment and cycle
    Kept->>JSM: Claim, fence, then one create-request call as the app
    JSM-->>Kept: Request key
    Kept->>DB: Row REQUESTED, audit ACCEPTANCE_REQUESTED
    Cu->>JSM: Opens the request in the portal
    JSM->>Kept: Delivery confirmation panel, PORTAL module
    alt Customer confirms
      Cu->>Kept: Confirm delivery
      Kept->>DB: Acceptance CONFIRMED, commitment FULFILLED, audit CUSTOMER_CONFIRMED
    else Customer reports a gap with a reason
      Cu->>Kept: Report a gap
      Kept->>DB: Acceptance GAP_REPORTED, commitment ACTIVE in the next cycle, audit GAP_REPORTED
    end
  else JSM setup incomplete before dispatch
    Kept->>DB: Row REQUEST_FAILED, nothing was sent, retried on a later recompute
  end
```

The panel shows the customer only an allow-listed set of fields (vendor, promise, contract date, delivery date,
decision, their own gap note). It never shows ARR, forecast, owner or Jira issue keys. Ambiguous or refused
dispatch outcomes are covered in [Diagram 4](#diagram-7-j3-dispatch-concurrency-and-failure-handling).

### Diagram 4: J2 gap hold and redelivery

After a gap report, the same unchanged Jira `Done` must not trigger a second request or let the customer confirm
work they just rejected ([ADR 0022](docs/adr/0022-gap-reported-hold-until-redelivery.md)). The hold is the new
cycle's acceptance row in state `AWAITING_REDELIVERY`.

```mermaid
flowchart TD
  G["Customer reports a gap in cycle N"] --> R1["Cycle N row: GAP_REPORTED, note kept"]
  G --> R2["Commitment returns to ACTIVE in cycle N+1"]
  R2 --> H["Cycle N+1 row: AWAITING_REDELIVERY"]
  H -->|"Same Done, edits, events, sweeps, Jira outage, reopened work"| H
  H -->|"Every primary issue Done and at least one resolved strictly after the gap report"| P["Row becomes PENDING_REQUEST"]
  H -->|"Editor marks ready for re-acceptance with a reason of 15 characters or more"| W["Hold lifted only: still needs Jira to show Done"]
  W --> P
  P --> NEW["One new request is raised for cycle N+1"]
  NEW -->|"Customer confirms the new request"| F["Cycle N+1 CONFIRMED, commitment FULFILLED"]
  OLD["The cycle N request"] -->|"Answered later"| X["This request is no longer current"]
```

Redelivery is judged by the resolution **instant** of the primary issues (`resolvedAt`), not by the issue's
`updated` timestamp or its calendar day. A workflow that never stamps a resolution needs the Editor action.

### Diagram 5: Discovery and approval workflow

Discovery is **pull-based and on demand**. Nothing runs when an issue is created, and nothing is stored until an
Editor decides ([ADR 0019](docs/adr/0019-auto-discovery.md), which rejected an `issue created` trigger for now).

```mermaid
flowchart TD
  A["Administrator saves discovery rules in Settings (audited)"] --> B["Editor opens the Discovery inbox"]
  B --> C["Kept runs the rules as JQL as that user, at most 50 issues, newest first"]
  C --> D["Candidates are shown, not stored"]
  D --> E{"Editor decision"}
  E -->|"Dismiss"| X1["Stored as DISMISSED, can be reopened"]
  E -->|"Reject with a reason"| X2["Stored as REJECTED, can be reopened"]
  E -->|"Approve"| F["Compare-and-set claim APPROVING with a pre-minted commitment id"]
  F --> G["Create the commitment from the Editor's form, pre-filled only from mapped Jira fields"]
  G --> H["Link the issue as PRIMARY, optionally activate"]
  H --> I["Decision APPROVED, audit DISCOVERY_APPROVED"]
  F -.->|"Crash: APPROVING older than 10 minutes"| J["Finished with the same commitment, never a copy"]
```

## Security and authorization

Authorization is server-side and checked on every call. The browser never decides a role, a status or what is
visible.

### Diagram 6: Authorization and security boundaries

The Forge platform tells the resolver which module the call came from. A function runs only for the modules
that allow-list it, and everything not listed is closed to the portal and the issue panel by default
([ADR 0020](docs/adr/0020-module-aware-authorization.md)). Roles are then checked inside the handler.

```mermaid
flowchart TD
  U["Call arrives at kept-resolver"] --> F["Forge supplies context.extension.type, the payload is never trusted for the module"]
  F --> M{"Module"}
  M -->|"jira:globalPage"| GP["GLOBAL_PAGE"]
  M -->|"jira:issueContext"| IP["ISSUE_PANEL"]
  M -->|"jiraServiceManagement:portalRequestDetail"| PT["PORTAL"]
  M -->|"anything else or missing"| NX["Unknown module: every call is refused"]
  GP --> A{"Is this function allow-listed for the module"}
  IP --> A
  PT --> A
  A -->|"no"| D["FORBIDDEN before any read or write, api.module_denied logged"]
  A -->|"yes"| R{"Role check inside the handler"}
  R -->|"Global page, any Jira user"| V["Viewer: read-only, ARR omitted entirely"]
  R -->|"Global page, member of the configured editor group"| E["Editor: writes allowed, ARR included"]
  R -->|"Global page, Jira administrator"| AD["Administrator: Settings and Automation Center"]
  R -->|"Issue panel"| IPF["getIssueContext and simulateSlip only, ARR only in the editor shape"]
  R -->|"Portal, account type customer and the request's recorded reporter"| C["Customer: own request only, allow-listed fields"]
```

| Role            | Who                                                                                                                | Can                                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| Viewer          | A Jira user who can open the Kept page                                                                             | Read ledger, detail, risk, Proof Pack and CSV export. **No ARR in any response.**                        |
| Editor          | A member of the Jira group an administrator names in Settings. Until it is set, nobody is an Editor (fail closed). | Create, edit, activate, waive, link, import, approve discovery, resolve acceptance exceptions. Sees ARR. |
| Administrator   | A Jira administrator, checked separately from the Editor group                                                     | Settings (editor group, JSM setup, discovery rules) and the Automation Center                            |
| Portal customer | A JSM customer who is the recorded reporter of their own delivery-confirmation request                             | Confirm delivery or report a gap on that request, nothing else                                           |

This is a fixed two-level model (Viewer and Editor) plus the administrator check. **Role-based access control
is not customizable**: the only configurable item is the name of the Editor group. A portal customer is never
treated as an internal Editor, even if the same account is also in the Editor group, because the module
allow-list refuses internal functions on the `PORTAL` module.

Further rules, each enforced in code and tests:

- **ARR is Editor-only.** It is absent from Viewer responses, from the Proof Pack for every role
  ([ADR 0017](docs/adr/0017-proof-pack.md)), from the customer panel, from the Jira entity property and from logs.
- **Customer responses are an allow-list**, not a filtered copy of internal data.
- **No secrets or sensitive data in logs**: the logger drops ARR, emails, notes, titles, tokens and Atlassian
  account IDs.
- **No egress.** The manifest declares no external permissions; a manifest contract test enforces it.
- **Personal-data reporting.** Stored Atlassian account IDs are reported to Atlassian once per 7-day cycle, and
  a closed account's ID is replaced everywhere by `system:erased-account`
  ([ADR 0024](docs/adr/0024-personal-data-reporting-and-account-erasure.md)).
- The audit trail is append-only, except for that closed-account placeholder. See the [security and privacy](docs/SECURITY_AND_PRIVACY.md) and
  [threat model](docs/THREAT_MODEL.md) documents.

### Customer data isolation

A customer reaches Kept only through the panel on their own delivery-confirmation request. What that surface
can see is limited in code, not by convention:

- **Identity comes from the platform.** The request key and the caller's account come from the Forge module
  context. A request key or commitment id in the payload does not change what is returned.
- **Own request only.** The acceptance is loaded only if the caller is the request's recorded customer. Any
  other caller gets `NOT_FOUND`, which is indistinguishable from "not a Kept request", so nothing hints that
  other promises exist.
- **Allow-listed response.** The panel receives exactly eight fields (`vendor`, `promise`, `contractDate`,
  `deliveredOn`, `decision`, `decidedAt`, `gapNote`, `canDecide`), built field by field rather than by filtering
  an internal record. ARR, forecast, risk, owner, internal notes, audit actors, Jira keys and other commitments
  are never part of it.
- **Internal functions are closed to the portal.** Every function outside the portal allow-list answers
  `FORBIDDEN` for the `PORTAL` module ([ADR 0020](docs/adr/0020-module-aware-authorization.md)).
- **Internal comments stay internal.** Kept's notification comments on a service-desk request are internal.

All of this is covered by unit and security tests. It was also observed live on the development site with a
genuine portal-only customer on 2026-12-19 (own requests only, another customer's request refused by Jira, the
panel's fixed field list, internal functions refused, no internal comment visible to the customer); the evidence
is recorded in the [implementation checklist](docs/IMPLEMENTATION_CHECKLIST.md). A Viewer's view of the
internal pages has **not** been verified live.

## Data and integration boundaries

| Boundary                     | How Kept uses it                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Forge SQL (MySQL-compatible) | The source of truth: commitments, links, acceptance rows, audit events, event inbox, notification state, settings. Migrations are append-only, idempotent and one statement each.                                                                                                                                                                                                                                                                           |
| Jira REST, as the user       | Project and issue discovery, issue picker, owner search, discovery rules: Jira's own permissions decide what is visible.                                                                                                                                                                                                                                                                                                                                    |
| Jira REST, as the app        | Delivery facts for system evaluation and the daily sweep, the derived `kept-commitments` entity property, and owner notification comments on the linked issue.                                                                                                                                                                                                                                                                                              |
| JSM REST                     | Reads service desks and request types for setup (administrators). Raises the delivery-confirmation request as the app on behalf of the mapped customer. JSM offers no documented idempotency key for creating a request.                                                                                                                                                                                                                                    |
| Jira entity property         | `kept-commitments` = `{active, due, status}` with no ARR. SQL stays the source of truth; the property is repaired by recompute and the sweep. JQL indexing behaviour and latency are not verified on a live site.                                                                                                                                                                                                                                           |
| Notifications                | Jira comments on the linked issue, with a stored dedupe key ([ADR 0009](docs/adr/0009-event-pipeline-and-notification-outbox.md), [ADR 0021](docs/adr/0021-unknown-forecast-never-comments.md)). There is no email, chat or webhook channel. Owner messages for upcoming deadlines, long-waiting acceptance, sync failures and customer gap reports are **not built** ([ADR 0015](docs/adr/0015-real-product-no-demo-jsm-acceptance-automation-status.md)). |
| Scopes                       | `read:jira-user`, `read:jira-work`, `write:jira-work`, `read:servicedesk-request`, `write:servicedesk-request`. No new scope was added for J2 or J3.                                                                                                                                                                                                                                                                                                        |

## Reliability and failure handling

### Diagram 7: J3 dispatch concurrency and failure handling

This is the **intended design** from [ADR 0023](docs/adr/0023-acceptance-request-claim-fence-and-unknown-outcome.md),
which the code implements. Which parts have been observed on a live site is listed in the table below the
diagram, not implied by it.

Kept aims for **at-most-once automatic dispatch** and explicit, audited reconciliation. It does **not** claim
exactly-once delivery: between "JSM created the request" and "Kept stored its key" Kept cannot know the outcome,
and JSM has no documented idempotency guarantee. The design makes that window safe (no automatic duplicate,
positive adoption only, an Editor decides) rather than removing it.

```mermaid
flowchart TD
  A["PENDING_REQUEST row, one per commitment and cycle"] --> B["Claim: one conditional UPDATE sets claim_token, claim_expires_at (90 s) and a random 12-hex request_marker"]
  B -->|"another worker won"| Z1["Do nothing"]
  B -->|"unique index uq_acceptance_marker refuses the marker"| B2["Draw a new marker, at most 4 redraws, never send"]
  B2 --> B
  B -->|"worker dies before the fence"| X["Lease expires, row returns to PENDING_REQUEST, nothing was sent"]
  X --> A
  B --> C["Preflight: JSM settings and customer contact, no HTTP call"]
  C -->|"incomplete"| F["REQUEST_FAILED: nothing sent, retried on a later recompute"]
  C --> D["Fence: conditional UPDATE needs own token and a live lease, attempt_count + 1, lease 330 s"]
  D -->|"lost or lease expired"| Z2["Do not send"]
  D --> E["REQUEST_DISPATCHED: exactly one create call, never retried automatically"]
  E -->|"request key returned"| G["REQUESTED: key stored and audited"]
  E -->|"400 401 403 404 422 429"| H["REQUEST_REFUSED: an Editor may retry, with a reason"]
  E -->|"timeout, 5xx, 409, unreadable 2xx, crash, lease expiry"| U["REQUEST_OUTCOME_UNKNOWN: audited, never re-sent by the system"]
  U --> L["Reconcile lookup by marker, as the app, at most every 5 minutes"]
  L -->|"exactly one strict match"| G
  L -->|"none or ambiguous"| U
  U --> ED["Editor: link a verified request, or raise a new one"]
  ED -->|"link, same strict check"| G
  ED -->|"raise new: reason, duplicate-risk acknowledgement, 15 minutes unknown, fresh lookup finds nothing"| A
```

**What the design is built on (migrations v014 to v018):**

| Migration | Statement                                                                 | Responsibility                                                         |
| --------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| v014      | `ADD COLUMN claim_token CHAR(36) NULL`                                    | Identifies the single worker that holds the claim                      |
| v015      | `ADD COLUMN claim_expires_at DATETIME(3) NULL`                            | Lease end for the claim and, after the fence, for the dispatch window  |
| v016      | `ADD COLUMN attempt_count INT NOT NULL DEFAULT 0`                         | Counted atomically at the fence, never when a claim is merely acquired |
| v017      | `ADD COLUMN request_marker CHAR(12) NULL`                                 | Per-attempt random marker, embedded in the JSM summary                 |
| v018      | `CREATE UNIQUE INDEX uq_acceptance_marker ON acceptance (request_marker)` | Makes marker uniqueness a database fact; **mandatory** for dispatch    |

Dispatch is available only when v014 to v018 are all applied. Until then Kept claims and sends nothing and
logs `acceptance.dispatch_unavailable`. There is no application-only uniqueness fallback.

**Intended design versus what has been observed.** Everything below was observed on the development site
only, with Jira Outgoing Mail disabled, as single runs on 2026-12-19. They are evidence of those runs, not a
general guarantee.

| Scenario                                                                           | Observed result                                                                                                    |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Concurrency: five parallel manual re-evaluations plus one asynchronous Jira worker | Exactly one JSM request was created, no duplicate, no unexpected retry                                             |
| Crash before the fence                                                             | No request while the lease was live. After expiry the next recompute created exactly one                           |
| Crash after the fence, before sending                                              | No request. The row became `REQUEST_OUTCOME_UNKNOWN` and was never retried by the system. The lookup found nothing |
| Crash after sending, before recording                                              | The request existed in JSM. After lease expiry the lookup adopted it by marker. No second request was sent         |
| Editor recovery, including two simultaneous "raise new" calls                      | The safeguards refused invalid attempts. Two parallel calls produced one new request and one conflict              |
| **Forced marker collision**                                                        | First attempt (2026-12-19) **failed**; **passed on re-run after the fix** (2026-12-20). See below                  |

The crash scenarios used a temporary, development-only fault build that has since been removed; the
development site was then redeployed with the clean build, and a repository test fails if any such code
returns to `src/` or the manifest.

**The marker-collision finding.** Forge SQL reports a duplicate key with the SQL driver detail in a `debug`
field, which the installed `@forge/sql` exposes as `error.context.debug`. The error classifier looked only at
`message` and `code`, so a refused marker was not recognised and the redraw never ran. The claim failed closed:
nothing was sent. The fix, written test-first, is now in the clean development build (2.18.0): the classifier
reads the driver detail and reports which unique key failed, and the claim treats a duplicate as a marker
collision only when the marker index is named, or, if the error names no key, when a follow-up lookup finds
another row holding that marker. The live re-run on 2026-12-20 (a temporary diagnostic build, since removed)
showed the database error `ER_DUP_ENTRY` (errno 1062) naming `uq_acceptance_marker`, the claim result
`MARKER_TAKEN`, a fresh marker persisted by the redraw, and no request sent. That is a **functional observation
of v018**; there is no supported read-only way to inspect the live schema (column types and the index) from the
app, so independent introspection does not exist.

### Diagram 8: Scheduled reconciliation and migration flow

Deploying a new version does not by itself migrate the database. Migrations run in a queue consumer, triggered
by the install or upgrade lifecycle event or by the daily trigger. `avi:forge:upgraded:app` fires for **major**
version upgrades only, so a minor deployment's migrations were observed to run at the next daily trigger
(v014 to v018 were applied by the daily trigger on 2026-12-19, hours after the deployment). Every migration is
idempotent, so repeated runs are safe.

```mermaid
flowchart TD
  I["App installed, or upgraded to a new major version"] --> LT["migration-enqueue: lifecycle trigger"]
  DT["Daily scheduled trigger"] --> DR["daily-reconciliation"]
  DR -->|"step 1"| MQ["schema-migration-queue"]
  LT --> MQ
  MQ --> MR["migration-run consumer, up to 900 s"]
  MR --> RUN["Forge SQL migration runner: every migration is enqueued, the runner skips applied names and runs the rest in order"]
  RUN --> LED["Forge records which named migrations ran"]
  MR --> REC["last_migration run record, counters only"]
  MR -->|"throws after 60 s of retries"| RD["Platform redelivers the event, at least once"]
  RD --> MR
  DR -->|"step 2"| SW["dailySweep"]
  SW --> S1["Copy stranded audit events from the outbox, settle the settings slot"]
  S1 --> S2["Repair the event inbox and notifications"]
  S2 --> S3["Reconcile stale acceptance rows, at most 25"]
  S3 --> S4["Re-evaluate every open commitment, in batches of 100, one failure never stops the rest"]
  S4 --> S5["Repair derived issue properties"]
  S5 --> S6["last_sweep run record"]
```

The sweep is isolated per step and per commitment: a failure is logged and counted, and a sweep failure is
thrown only after the migration has been re-enqueued, so it never blocks schema convergence.

**Other reliability rules**

- Events are at-least-once, duplicate, late or out of order. Consumers are idempotent and re-read Jira
  instead of trusting an event payload as the latest truth.
- Missing, stale or partial Jira facts produce `UNKNOWN`, never a green status.
- Every commitment change writes an audit event through an outbox, because Forge SQL has no multi-statement
  transactions ([ADR 0006](docs/adr/0006-audit-outbox-no-transactions.md)). Each claim-path statement is one
  conditional `UPDATE`.

## Technology stack

| Area       | Choice                                                                                          |
| ---------- | ----------------------------------------------------------------------------------------------- |
| Platform   | Atlassian Forge, runtime `nodejs24.x`; modules for Jira, JSM, SQL, events, scheduled triggers   |
| Storage    | Forge SQL (MySQL-compatible)                                                                    |
| Frontend   | Forge Custom UI: React 18.3, Vite 8, one bundle for all three modules                           |
| Language   | TypeScript 6 (strict), ESM                                                                      |
| Forge SDKs | `@forge/api`, `@forge/bridge`, `@forge/events`, `@forge/resolver`, `@forge/sql`, `@forge/react` |
| Quality    | Vitest 5 with coverage thresholds, ESLint 10 with `typescript-eslint`, Prettier                 |

There is no production runtime dependency beyond the Forge SDKs and React.

## Installation and development setup

**Trying Kept on your own Jira site?** Follow the [installation guide](docs/INSTALLATION_GUIDE.md). The
[Privacy Policy](docs/privacy-policy.md) and [Terms of Service](docs/terms-of-service.md) apply to the installed app.
The rest of this section is for developers building Kept from source.

**Prerequisites.** Node 22.12 or newer runs tests, lint and typecheck. The Forge CLI needs Node `^22.23.4`,
`^24.22.1` or `>=26.12.1`; `npm run check:runtime` tells you what you have. Node 24 LTS is recommended. You
need an Atlassian account and a **development** Jira and JSM site for anything beyond unit tests.

```bash
npm install
npm run check:runtime
npm run verify        # format:check + lint + typecheck + tests
npm run build:ui      # builds the Custom UI into static/kept-ui
```

Deploying to a development site (the manifest already carries an `app.id`; register your own copy of the app
first if it is not yours):

```bash
forge login
forge lint
forge deploy --environment development
forge install          # choose Jira and your development site when prompted
```

First-run setup on the site, in the Kept page under Settings:

1. Name the Jira group whose members may edit commitments (`kept-commitment-editors` is suggested). Until a
   group is set, nobody is an Editor.
2. For customer acceptance, choose the JSM service desk and request type and map each Kept customer to a portal
   customer account. Link the Jira issue **before** activating a commitment so the first notification has a
   target.
3. Optionally define Discovery rules. The Automation Center reports what each automation has actually done.

Portal customers can open the Delivery confirmation panel only while the app's **distribution status** in the
Developer Console is "Sharing"; that is a console setting, not a manifest one, and the app cannot check it.
Do not install on a production site: Kept is not production ready. See
[local development](docs/LOCAL_DEVELOPMENT.md) for runtime and platform details, including how Forge SQL is
simulated by SQLite in tests.

## Testing and verification

```bash
npm run verify          # format:check + lint + typecheck + tests (must pass before any commit)
npm run test:coverage   # coverage with domain thresholds
```

Latest local run (2026-12-20, `npm run verify`, exit 0): **118 test files, 2195 tests passed, 0 failed, 0
skipped**. Coverage, measured again on 2026-12-20 with `npm run test:coverage` (exit 0): 94.14 % statements,
88.94 % branches, 95.11 % functions, 95.71 % lines. The enforced thresholds apply to `src/domain/**` only (95 %
statements, 95 % functions, 95 % lines, 90 % branches). The suite includes:

- domain tests for the lifecycle, the forecast engine and the money and date rules;
- application tests with in-memory fakes for authorization, redaction, recompute, acceptance, the gap hold and
  the J3 claim, fence and reconcile logic;
- SQL adapter tests on a SQLite harness built from the real migration statements. This proves statement shape
  and semantics, **not** TiDB behaviour;
- security tests: module isolation across every function and module (including payload spoofing), a manifest
  contract (scopes, no egress), and a tripwire that fails if temporary QA fault code ever appears in `src/` or
  the manifest;
- a regression suite for the Forge duplicate-key error shape, built from the real `ForgeSQLAPIError` class.

The eight Mermaid diagrams in this README were rendered in a real browser (Mermaid 11.17.2) on 2026-12-20; all
eight parse and render without error. GitHub renders Mermaid with its own version, so a visual check on GitHub
after the push is still worthwhile.

**Browser regression (2026-12-20, Kept 2.18.0 on the development site, one Editor account).** A scripted run
passed 95 checks and reproduced no functional defect. It covered the keyboard shortcuts and their suppression
while typing or while a dialog is open, the help dialog, `g`-sequences, the Jira issue picker (open, project list
and search only), the issue panel and its what-if simulation, a keyboard and focus walk, contrast in light and
dark themes, loading and error states with recovery, Ledger, Risk and Detail navigation, the evidence quality
card and the Proof Pack. No save, link, waive or other write call was made. **Not covered:** a Viewer's view
(blocked: no genuine non-Editor login exists), the paging shortcuts `[` and `]` (not testable: the site has one
page of data), saving or removing a link, Discovery reject, dismiss and reopen, and the waive and renegotiate
forms. No axe run or screen-reader test was made, and no WCAG conformance is claimed. Observations from this run
are listed under [Known limitations](#known-limitations).

Live verification is a separate activity from the unit suite. The earlier live runs and their PASS, FAIL, BLOCKED
or NOT TESTED status are recorded in [docs/IMPLEMENTATION_CHECKLIST.md](docs/IMPLEMENTATION_CHECKLIST.md). The
J3 live runs summarised in this README are recorded in that checklist (J3 note); the raw evidence is local only and
not in Git. The platform assumptions and what remains pending are in
[docs/platform/ATLASSIAN_VERIFICATION.md](docs/platform/ATLASSIAN_VERIFICATION.md).

## Current implementation status

Status is reported per stage and is never collapsed into a single "complete". As of 2026-12-21 the development
installation runs the clean repository build (redeployed as 2.24.0 after temporary test builds 2.19.0, 2.21.0 and 2.23.0; the
deployed source tree is identical to the clean 2.18.0; no temporary test code, absence checked live); staging and production still hold a
2026-12-16 build and have received none of the J2 or J3 work.

| Capability                                                              | Implemented              | Locally tested | Development deployed                                                                        | Live verified (development site)                                                                                                                                                                                                                                                                                                                                                                                                                 | Pending or not verified                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------- | ------------------------ | -------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ledger, forecast, risk, issue panel, Proof Pack, CSV, Automation Center | Yes                      | Yes            | Yes                                                                                         | Editor flows, CSV template and export, waive and renegotiate through the API, issue panel with what-if, keyboard shortcuts, dark theme (see checklist)                                                                                                                                                                                                                                                                                           | Viewer cases (needs a genuine non-editor login); waive and renegotiate forms in the browser; Discovery reject, dismiss, reopen; saving or removing a link in the issue picker; paging shortcuts `[` and `]` (not testable with one page of data); JQL index behaviour |
| UI regression: shortcuts, accessibility, themes, states, navigation     | Yes                      | Yes            | Yes                                                                                         | 95 scripted checks passed on 2026-12-20 on Kept 2.18.0 with one Editor account; no write call was made; no functional defect reproduced                                                                                                                                                                                                                                                                                                          | Viewer role; `[` and `]` (one page of data); saving links; Discovery reject, dismiss, reopen; waive and renegotiate forms; axe and screen-reader runs; five low-severity observations (see Known limitations)                                                         |
| JSM customer acceptance (confirm, report a gap)                         | Yes                      | Yes            | Yes                                                                                         | Portal-only customer: panel loads, own request only, internal functions refused from the portal, both answer paths, duplicate protection, internal-comment privacy                                                                                                                                                                                                                                                                               | The customer-facing "Sharing" distribution status cannot be checked by the app                                                                                                                                                                                        |
| Module-aware authorization (ADR 0020)                                   | Yes                      | Yes            | Yes                                                                                         | Internal functions refused from the portal module                                                                                                                                                                                                                                                                                                                                                                                                | Viewer-role behaviour live                                                                                                                                                                                                                                            |
| Gap hold and redelivery (ADR 0022)                                      | Yes                      | Yes            | Yes                                                                                         | Same Done and edits asked nothing, reopen plus Done raised exactly one request, old request answered "no longer current", Editor release raised one                                                                                                                                                                                                                                                                                              | Workflows that never stamp a resolution rely on the Editor action                                                                                                                                                                                                     |
| J3 claim, lease, fence, reconcile (ADR 0023)                            | Yes                      | Yes            | Yes, v014 to v018 applied (runner evidence; live schema confirmed in the Developer Console) | Single-run observations: concurrency, crash before fence, crash after fence, crash after send, Editor recovery, forced marker collision (re-run after the fix), clean-build check L5 (8 of 8 assertions), D5 index-lag probes (10 of 10 visible on the first poll, 2026-12-21), SQL-failure crash point `AFTER_SEND_RECORD_FAILS` (one run, 2026-12-21), Editor `LINK` and REFUSED resolution with retry (ADR live L4, one run each, 2026-12-21) | Live verification (ADR L0 to L5) complete on development only; staging and production not deployed; Viewer role live; the ADR status line not updated                                                                                                                 |
| Marker-collision classification fix                                     | Yes, committed (b759456) | Yes            | Yes (clean 2.18.0)                                                                          | Yes, one forced re-run on 2026-12-20                                                                                                                                                                                                                                                                                                                                                                                                             | Not committed; the index itself cannot be inspected independently                                                                                                                                                                                                     |
| Discovery (ADR 0019)                                                    | Yes                      | Yes            | Yes                                                                                         | Candidate listing and approval earlier on the development site                                                                                                                                                                                                                                                                                                                                                                                   | Reject, dismiss and reopen live; not event-driven by design                                                                                                                                                                                                           |
| Staging and production                                                  | n/a                      | n/a            | **No**                                                                                      | **No**                                                                                                                                                                                                                                                                                                                                                                                                                                           | Not part of this work                                                                                                                                                                                                                                                 |

Kept is **not** production ready, and nothing in this README should be read as a production claim.

## Known limitations

- **Not exactly-once.** Request creation is at-most-once for automatic dispatch with explicit reconciliation.
  A duplicate request can still exist if an Editor authorises a new request while the original was merely slow to
  appear, or if a create held inside the platform completes after an Editor action.
- **JQL search is an index.** The marker lookup used for reconciliation depends on search freshness. It was
  measured once on the development site (D5, 2026-12-21: 10 of 10 probe requests visible on the first poll, about
  1.2 to 1.4 s), which does not bound the lag on other sites. The throttle (5 minutes) and the minimum unknown period for raising a new request
  (15 minutes) are constants that can be raised.
- **Discovery is pull-based.** Candidates appear when an Editor opens the inbox, at most 50 per run. It is not
  real-time and not event-driven. Sprint, reporter and child-issue discovery are not implemented.
- **No external notifications.** Owner messages for upcoming deadlines, long-waiting acceptance requests, sync
  failures and customer gap reports are not built. A gap report is audited and re-evaluated, and the commitment
  is held, but the owner is not messaged.
- **Issue panel works in the new Jira issue view only.** Jira mobile-app panels are not verified.
- **Customer portal access depends on a console setting** (distribution status "Sharing") that the app cannot
  verify.
- **Unmapped customers retry noisily.** If a customer has no mapped JSM contact, the recompute fails before anything
  is sent and the platform redelivers the event (observed about every 15 minutes, for up to the platform's 24-hour
  retention window); the daily sweep tries again. Nothing is sent and nothing is lost, but it is noisy. Waiving the
  commitment or mapping the contact stops it. Each retry also logs a Forge wrapper `TypeError` (`Buffer.byteLength`);
  its cause is not proven (see the implementation checklist).
- **J3 live verification is development-only and has recorded limits.** ADR 0023's live rows L0 to L5 all passed
  on the development site (one observed run each); staging and production have not been verified. In the last
  run (L4, 2026-12-21): the database rows of the two QA commitments created for it (C-121 and C-122) were not
  read directly, because the Developer Console table viewer could not show them, so their state rests on the
  product's own state view, the audit trail and the counters; a real Viewer on the Global page was not tested
  (the Viewer login is blocked); the `LINK` test row was prepared with the ADR's D4 fault hook and an admin
  contact remapping (instrumentation, not a product path), while every Editor action ran on the clean build;
  and the audit method `CREATED` on that request does not by itself prove the link (the hook run wrote it
  first), so the link is evidenced by the `ACCEPTANCE_RECONCILED` (`LINK`) event and the state transition. The
  C-118 retry churn and the Forge wrapper `TypeError` (above) remain open owner items.
- **Roles are fixed** (Viewer, Editor, administrator). Only the Editor group name is configurable.
- **The `ALTERNATIVE_CONFIRMATION` lifecycle transition** exists in the domain but is not exposed through any API.
- **Ctrl+K command palette and event-driven discovery** are not implemented.
- **Live Forge SQL schema cannot be inspected read-only** from the app, so migration results rest on runner
  evidence and on the behaviour of the statements that use the new columns.
- **Viewer-role behaviour has not been verified live.** It needs a genuine non-Editor Jira login, which does not
  exist on the development site. Viewer redaction (no ARR in any response) is covered by unit and security tests
  only.
- **Five low-severity UI observations**, recorded by the 2026-12-20 browser regression. None is a confirmed
  functional defect, and none has been changed in the code:
  1. The white check mark on the green "delivered" marker in the ledger measures 4.21:1 against its fill (a 9 px
     glyph, 11 occurrences). A graphic needs 3:1 and text needs 4.5:1, so whether this is a WCAG shortfall
     depends on how the glyph is classified. It is an observation, not a confirmed failure.
  2. Two tables on the Risk page have a visible heading but no `<caption>` or `aria-label`.
  3. The shortcut help dialog is a native `<dialog>` inside the Jira iframe. Pressing Tab can move focus to the
     Jira page outside the iframe and back. No keyboard trap was observed, and Esc closes the dialog.
  4. In the Jira issue picker, pressing Enter in the search box does not start the search; the Search button does.
  5. For about one to two seconds after a ledger search is typed, the `j` shortcut still acts on the previous
     list, because the filtered list arrives after the debounce and a server round trip.
- **Operational issue, not a defect found by this regression:** one QA commitment on the development site has a
  customer with no mapped JSM contact and keeps being retried. It was left as it is on purpose; waiving it or
  mapping the contact is the owner's decision.

## Roadmap

Only items that are already documented as open or deliberately deferred are listed here; there is no committed
schedule.

1. **J3 is closed on the development site only.** Every row of ADR 0023's live table has passed there (forced
   collision, L5 with 8 of 8 assertions, the D5 index-lag measurement, the SQL-failure crash point and, on
   2026-12-21, the Editor `LINK` and REFUSED resolution with retry). The ADR's status line and its row N9 (which
   said "three points" where D4 and L3 name four) were corrected in the same documentation commit. What remains
   is outside J3's development sign-off: staging and production verification, Viewer QA, and the open owner
   items under Known limitations.
2. **Viewer QA** with a genuine non-editor account (14 cases, including the Viewer CSV), and a paging check
   (`[` and `]`) once a site holds more than one page of commitments.
3. **Verify JQL indexing** of the `kept-commitments` entity property on a live site.
4. **Decide a staged rollout** to staging and production (J3's live verification is complete on development only).
5. **Deferred by decision or not built yet:** owner notifications listed under Known limitations, sprint,
   reporter and child-issue discovery, a Won't-Do validator and a workflow validator
   ([ADR 0015](docs/adr/0015-real-product-no-demo-jsm-acceptance-automation-status.md)), event-driven discovery
   (rejected for now in [ADR 0023](docs/adr/0023-acceptance-request-claim-fence-and-unknown-outcome.md), D3).
6. **Name.** "Kept" is a provisional name pending Marketplace availability.

## Demo and hackathon submission

This repository is Kept's submission to the Atlassian Codegeist 2026 hackathon. Judges: see the
[installation guide](docs/INSTALLATION_GUIDE.md).

**The pitch in brief.**

- _Problem:_ customers are promised dates in contracts and emails, while the work that delivers them lives in Jira.
  A date slips without anyone seeing it, and "Done in Jira" gets mistaken for "the customer got what we promised".
- _What Kept does:_ it ties each promise to its Jira work, forecasts delivery with a deterministic engine, shows
  the Promise Delta (**contract date − forecast date**: positive means spare days, negative means late), keeps
  Jira completion and customer acceptance as two separate events, and leaves an audit trail and an ARR-free
  Proof Pack behind.
- _How it is built:_ Forge only, with Forge SQL and one Custom UI bundle. There is no external service and no LLM
  call in the core. Roles, module boundaries and the customer panel are enforced on the server.
- _How honest the status is:_ everything has run on a development site only. The acceptance dispatch design (J3)
  has passed every live check in its ADR (development only), Viewer QA is blocked, and staging and production
  were not touched. The exact breakdown is
  in [Current implementation status](#current-implementation-status).

**Demo video.** A recording of the real Kept UI on the development installation (Kept 2.18.0), made with test
data only.

| Item         | Detail                                                                                                                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Length       | 3 min 23 s, 1920×1080, 30 fps, H.264 video with AAC audio                                                                                                                                  |
| Narration    | Offline synthesized voice, with the same text burned in as captions, so it is understandable without sound                                                                                 |
| Storyline    | Opening, Commitments Ledger, Risk Queue and the Promise Delta, Dependencies and Forecast Drift, commitment detail, Evidence Quality and the Proof Pack                                     |
| Data         | Existing QA commitments only. Nothing was created, edited, linked, approved, waived or requested during the recording; money and the account owner's name are masked                       |
| Verification | The file decodes without error, opens and plays in the Windows media engine, and its SHA-256 matches the recorded value `ec842d5dfdd4532e1972662081bd3633f1b4771bd1c4d507580df9fc001637f0` |
| Location     | **Not stored in this repository.** It is delivered with the hackathon submission                                                                                                           |

**What the demo deliberately does not show.** It does not show a customer acceptance request being created, the
JSM portal panel, the J3 dispatch safeguards, Discovery, CSV import, a Viewer's view, or any write action. The
"Customer acceptance: Not requested" state and the rule "Jira Done is not enough" appear as recorded product
state and text, not as a live acceptance flow. The closing card says that acceptance requests through Jira
Service Management are still being verified. The narration was checked only by an offline speech recognizer (92 %
of the words matched), not by a person listening.

## Contributing

Read [docs/PRODUCT_SPEC.md](docs/PRODUCT_SPEC.md), [docs/IMPLEMENTATION_CHECKLIST.md](docs/IMPLEMENTATION_CHECKLIST.md)
and the decisions in [docs/adr/](docs/adr/) first, then [AGENTS.md](AGENTS.md) for the repository conventions.
The ones that matter most:

- `npm run verify` must pass before any commit. `npm run format` fixes formatting.
- Architecture boundaries are enforced by ESLint: no business logic in handlers or UI, `console.*` only in
  `src/functions/**`, and Forge imports only in `infrastructure/` and `functions/`.
- One forecast and status implementation: `evaluateCommitment`. Never re-derive status elsewhere.
- Validators take `unknown` and return a `Result`; they never throw on bad input.
- Migrations are append-only (`vNNN_`), idempotent and one statement; never edit a shipped one.
- No egress, no external services and no LLM calls in the core.
- Never log ARR, contract text, emails, notes or tokens; omit ARR from non-Editor responses entirely.
- Never mark a check passed that was not run; record BLOCKED with the prerequisite. Record material decisions as
  ADRs.

## License

Proprietary and unlicensed for redistribution: `package.json` declares `UNLICENSED` and marks the package
private, and the repository contains no `LICENSE` file. All rights are reserved by the project owner.
