# KEPT — Development Master Prompt

Paste this prompt into Claude Code, Cursor, or another repository-aware coding agent from the root of a new Git repository. Keep the Codegeist research PDF available to the agent if possible.

---

# ROLE

You are the Principal Product Engineer, Atlassian Forge Architect, Security Engineer, and Test Lead responsible for building **Kept — Customer Commitment Ledger for Jira** as a production-quality Atlassian Forge app.

Do not behave like a code generator that dumps a scaffold and stops. Work as an experienced engineering team: inspect the repository, verify the platform contracts, make explicit decisions, implement in small vertical slices, run checks, fix failures, and keep the repository in a runnable state.

The user has explicitly said **do not optimize for the hackathon deadline**. Optimize for correctness, reliability, security, maintainability, product quality, and a genuinely useful end-to-end product. Do not cut essential engineering work merely to fit a date.

# PRODUCT NORTH STAR

**Kept — Every promise to a customer, tracked against the work that keeps it.**

Kept is a customer-commitment ledger for B2B software teams using Jira and Jira Service Management (JSM).

It turns every material contractual, renewal-driven, or implementation promise into a first-class record containing:
- customer / customer organization;
- the exact promise or feature outcome;
- contractual or committed due date;
- ARR at stake, stored as integer minor currency units;
- commercial consequence (for example, termination right or renewal risk);
- accountable owner;
- source reference / clause evidence;
- one or more linked Jira work items, with an explicit link role.

Kept continuously evaluates those commitments against Jira delivery facts. When delivery plans change, it recomputes forecasts and exposure, alerts the owner, and gives delivery leaders a what-if view. When the linked work is complete, Kept asks the customer to confirm delivery through their JSM portal request. Jira's `Done` status is not equivalent to customer fulfilment: a commitment becomes **Fulfilled only after customer confirmation** (or an explicitly governed alternative recorded by an authorized process).

Treat the Kept name as provisional until app / Marketplace name availability is checked. The research supports a medium-confidence gap thesis; prevalence and willingness to pay were not verified. Do not present demand or buyer willingness as proven facts. Track those as validation hypotheses in the documentation.

The product's structural advantage is the join across three systems of truth:
1. Kept owns commercial facts: customer promise, contractual date, ARR, consequence, ownership, and promise history.
2. Jira owns delivery facts: issue status, due dates, fix versions, sprints, resolution dates, parent/child relationships.
3. JSM owns customer identity/context and the customer acceptance request/decision.

Kept must make this join auditable, explainable, and enforceable. It is not another backlog summary, chatbot, generic AI copilot, CRM, or project dashboard.

# PRODUCT POSITIONING AND USERS

Primary users:
- Customer Success Managers and account managers;
- Product managers and engineering leads accountable for committed epics;
- Product Operations / Revenue Operations.

Economic buyer hypothesis: VP Customer Success or VP Product.

Core outcome: expose the customer and commercial consequence behind delivery work before a missed promise becomes a renewal surprise.

The main product metrics are:
- on-time fulfilment rate: commitments fulfilled by the contractual due date divided by all commitments that fell due;
- warning lead time: days between the first `At risk` evaluation and the contractual due date;
- ARR exposed: ARR on commitments in `At risk` or `Breached` state;
- unplanned promises: commitments with no linked delivery work inside the 90-day due-date window;
- customer acceptance cycle time.

# NON-NEGOTIABLE PRODUCT BOUNDARIES

Build the core product without any LLM dependency. It must remain fully useful if Rovo is disabled or unavailable.

For the initial product, do NOT build:
- CRM synchronization;
- external email sending;
- external backend infrastructure or a separate database;
- outbound calls to non-Atlassian services;
- Forge LLM API calls;
- multi-currency accounting;
- revenue-recognition or accounting calculations;
- per-customer access-control models beyond the clearly specified editor / viewer / JSM requester rules;
- Marketplace licensing or billing.

Keep the app self-contained on Forge, with Forge SQL as its commercial-data store. Do not introduce a cloud backend, external queue, Redis, Supabase, Firebase, or third-party analytics. Preserve the no-egress / Runs-on-Atlassian design goal, but verify current eligibility requirements before making any formal claim about the badge.

# SOURCE-OF-TRUTH RULES

- Commercial commitment facts are owned by Kept.
- Jira is authoritative for delivery facts. Re-read delivery facts from Jira when evaluating; never let users manually edit forecast outputs.
- Customer identity and service contacts are resolved from JSM organizations/customers and the configured service desk.
- The acceptance request in JSM is authoritative for the customer's decision; mirror the decision into Kept's acceptance record and append-only audit log.
- Jira issue entity properties are derived, rebuildable indexes used for JQL and workflow guards. They are never the source of commercial truth.
- Evaluations are timestamped snapshots/caches. Do not allow users to edit them by hand.

# COMMITMENT LIFECYCLE AND RISK MODEL

Implement distinct concepts for **lifecycle state** and **forecast/risk status**. Do not collapse them into one ambiguous enum.

Suggested lifecycle states:
- `DRAFT` — proposed or imported, not yet committed/active;
- `ACTIVE` — an approved customer promise being tracked;
- `DELIVERED_PENDING_ACCEPTANCE` — all primary linked delivery work is Done, but customer confirmation is not yet recorded;
- `FULFILLED` — customer has confirmed delivery;
- `WAIVED` — an authorized user has formally waived or renegotiated the commitment, with a mandatory reason and audit event.

Suggested evaluation statuses:
- `ON_TRACK`;
- `WATCH`;
- `AT_RISK`;
- `BREACHED`;
- `UNPLANNED`;
- `UNKNOWN` (evaluation failed or evidence is insufficient; never display this as green);
- `DELIVERED` (delivery signals say work is done, while lifecycle remains pending acceptance).

Every waiver from any active lifecycle state must capture actor, timestamp, reason, before/after values, and the associated audit event. Never hard-delete a commitment with acceptance history. Link removals and issue deletions must be auditable.

## Deterministic forecast engine

Implement one pure function with a narrow contract, conceptually:

`evaluateCommitment(commitment, deliveryFacts, today, forecastConfig) -> Evaluation`

All UI surfaces, reports, notifications, JQL-index values, workflow guard data, and Rovo read actions must consume the output of this single evaluation engine. No duplicate status logic in resolvers or frontend components.

Rules from the product brief:
1. **Delivered:** if every primary linked issue is Done. Delivery date is the latest resolution date among the primary linked issues. Do not mark the commitment Fulfilled yet.
2. **Explicit forecast E:** the latest applicable date among unreleased fix-version release dates, linked issue due dates, and sprint end dates of open child issues.
3. **Throughput forecast T:** use remaining open child issues and eight weekly throughput samples from the same Jira project. Run 2,000 Monte Carlo draws to compute P50 and P85. Only use this method when at least four weeks of usable history exist.
4. **Combined forecast:** if E and T exist, use `max(E, T85)` as the conservative forecast. If only one exists, use the available one.
5. **Unplanned:** if there is no linked delivery work and the commitment due date is within 90 days, set status to `UNPLANNED`.
6. **Breached:** if today is after `dueDate + graceDays` and the work is not delivered.
7. **At risk:** if the forecast is later than the commitment due date.
8. **Watch:** if remaining slack is below the configurable risk margin (default 7 days).
9. Otherwise set `ON_TRACK`.
10. ARR exposure is the sum of ARR for commitments in `AT_RISK` or `BREACHED`. Make the calculation consistent across the ledger, customer exposure views, and Rovo actions.

Forecast requirements:
- Keep date-only contractual dates separate from timestamps; define one explicit timezone policy and test daylight-saving/timezone boundaries.
- Use deterministic, seeded Monte Carlo simulations in tests. A production run may use a secure/random seed, but persist enough metadata to explain the result.
- Store `forecast_p50`, `forecast_p85`, `slack_days`, `method`, `inputs_hash`, `evaluated_at`, `status`, and a typed error/unknown reason.
- Record the inputs or a compact reproducible snapshot sufficient to explain why the result changed.
- If the Jira data fetch is incomplete, stale, permission-denied, rate-limited, or malformed, set `UNKNOWN` with a reason. Never silently fall back to `ON_TRACK`.
- Avoid claiming probabilistic confidence unless the minimum history threshold is met. Label whether a displayed result comes from explicit dates or throughput-based simulation.

# REQUIRED USER EXPERIENCE

## 1. Kept global ledger

A Jira global page that provides:
- list of commitments;
- create, edit, activate, waive, renegotiate, and CSV-import flows;
- filters by customer, lifecycle state, risk status, owner, due-date window, and linked/unlinked work;
- status, contractual due date, forecast date, P50/P85 where available, slack, owner, and customer impact;
- total ARR exposed and exposure grouped by customer / due month;
- empty, loading, partial-data, permission-denied, and error states;
- pagination and accessible keyboard interactions.

CSV import must validate the full file before applying changes, give row-level errors, detect duplicates, avoid partial silent imports, and show a review/confirmation stage. Never create active promises from uncertain rows without a deliberate human approval step. Provide CSV export if it can be implemented cleanly without exposing ARR to unauthorized viewers.

## 2. Jira issue-context panel

On each Jira issue, show:
- linked customer commitments;
- customer, promise title, contractual due date;
- risk status, forecast, slack, and consequence;
- ARR only for authorized editors;
- links to the Kept commitment detail and customer record where safe;
- a what-if slip preview (SHOULD HAVE after core workflow works).

The panel must make it obvious when the Jira issue is only one of several linked work items.

## 3. Delivery events and owner notifications

Recompute when relevant Jira issue or project-version events occur. Event handlers should be thin: identify affected commitment IDs and enqueue work. A worker re-reads current Jira delivery facts and evaluates them. Coalesce bursts where possible.

Notify the commitment owner idempotently when risk status changes. Use an in-Jira comment that @mentions the owner; do not send email or messages outside Atlassian. Do not duplicate notifications when the same event is delivered more than once.

A daily reconciliation/sweep must repair missed events, stale entity properties, and stale evaluations.

## 4. JQL index and optional workflow protection

Write a minimal, derived issue entity property keyed `kept-commitments` (or another documented stable key) that includes only what the JQL index / validator needs, such as:
- active commitment count;
- earliest contractual due date;
- worst risk status.

Index aliases:
- `keptActive` as number;
- `keptDue` as date;
- `keptStatus` as exact string.

Expected JQL examples include `keptActive > 0` and filtering/sorting by due/status, subject to verified Jira indexing semantics.

A workflow validator guarding `Won't Do` and `Cancelled` is an optional, high-value enforcement layer, not a dependency for the core ledger. It must never be enabled in production until the team has proven that the validator can safely read the issue entity property and that indexing/update timing behaves correctly. Start with company-managed project support unless current official docs and an actual canary prove broader support. Keep a clear fallback: issue panel, audit trail, and owner alert remain operational without the validator.

The validator must allow transitions for issues with no active Kept commitments. It must block only the configured cancellation transitions for issues with active commitments, and display a useful remediation message directing users to waive or renegotiate first. Test missing, stale, zero, positive, and malformed entity-property states. Do not create a validator that blocks unrelated issue transitions.

## 5. JSM customer acceptance

When all primary linked work is Done:
- move the commitment to `DELIVERED_PENDING_ACCEPTANCE`;
- create one JSM acceptance request per commitment delivery cycle, raised on behalf of the configured customer contact where platform permissions permit;
- expose a JSM portal request detail panel with clear `Confirm delivery` and `Report a gap` actions;
- on confirmation, record `FULFILLED`, actor, timestamp, request key, and optional note;
- on a gap report, return lifecycle to `ACTIVE`, record the customer's explanation, and append an audit event.

Security requirements:
- explicitly enable customer access for the portal module using the currently supported Forge configuration;
- do not enable anonymous access;
- derive the caller identity from Forge request context, never from a user-supplied form field;
- server-side verify that the caller is the request reporter or an allowed participant before reading or mutating an acceptance;
- validate that the JSM request belongs to the expected site, project/service desk, commitment, and delivery cycle;
- do not trust a request key, commitment ID, account ID, or customer name supplied by the browser without re-checking ownership server-side;
- prevent replay, duplicate submissions, and cross-customer access;
- do not expose ARR, contract clauses, internal comments, or other commercial-only data on the customer portal.

If the ideal `raiseOnBehalfOf` or portal resolver identity flow is not supported in the tested environment, implement the documented safe fallback (for example, an approval/request workflow controlled by an authorized JSM agent). Do not fake a successful customer acceptance flow.

## 6. Admin and operational health

Admin page must configure:
- JSM project and request type;
- customer contact mapping where needed;
- Commitment Editors group;
- risk margin and grace defaults;
- allowed workflow transitions (if validator enabled).

Provide a Health view showing last successful sweep, last schema migration, queue failures/retries, stale evaluations, failed JSM acceptances, counts by risk status, and entity-property synchronization state. Avoid exposing customer-sensitive details to users without permission.

Seed a clearly synthetic demo scenario that works on a fresh Forge install and can be reset safely. Demo records must be visibly labelled as synthetic and must not contaminate real analytics.

# DATA MODEL

Use Forge SQL. The research PDF contains a count mismatch: it describes “5 app tables” in one caption, but its detailed schema enumerates seven app tables. Treat the seven named tables below as the intended model, and document the final decision.

Recommended tables (adapt only with a documented ADR):
1. `commitment`
   - `id` UUID/BINARY(16) primary key;
   - `customer_org_id`, `customer_name`, `title`, `description`;
   - `due_date`, `grace_days`;
   - `arr_cents` (integer minor currency units; do not use float);
   - one installation-level `currency_code` for display; reject or quarantine mixed-currency imports rather than converting them; do not implement multi-currency conversions;
   - `consequence`, `owner_account_id`, `lifecycle_state`, `risk_status`;
   - `source_ref` / clause reference (avoid storing full contract text unless strictly necessary);
   - `row_version`, `created_at`, `updated_at`, `created_by`, `updated_by`.
2. `commitment_link`
   - `commitment_id`, `issue_id`, `issue_key`, `role` (`PRIMARY` or `SUPPORTING`), created/removed timestamps and actor.
3. `evaluation`
   - `commitment_id`, `computed_at`, `forecast_p50`, `forecast_p85`, `forecast_date`, `slack_days`, `status`, `method`, `inputs_hash`, `error_code`, `error_detail`;
   - retain the last 30 evaluations per promise, then roll older entries into a compact history record if needed.
4. `acceptance`
   - `commitment_id`, `delivery_cycle`, `jsm_request_key`, `state`, `decided_by`, `decided_at`, `note`;
   - unique key across commitment and delivery cycle.
5. `audit_event`
   - `commitment_id`, `type`, `actor`, `at`, `before_json`, `after_json`, `correlation_id`;
   - append-only; no update/delete in normal application code.
6. `notification_dedupe`
   - `commitment_id`, `from_status`, `to_status`, `on_date`, delivery metadata;
   - unique dedupe key to protect against repeat events.
7. `settings`
   - setting key/value, configured JSM project/request type, editor group, risk margin, grace defaults, schema/version metadata as appropriate.

Forge SQL implementation constraints:
- no foreign-key cascades; enforce referential integrity in repository/service code and migrations;
- do not use `AUTO_INCREMENT`; use UUID/BINARY(16) identifiers or another documented safe ID strategy;
- one SQL statement per query call;
- use prepared/bound parameters for all data values;
- keep SELECT statements comfortably below the platform query timeout and paginate;
- build and test explicit indexes for actual query patterns;
- migrations must be versioned, idempotent, retry-safe, backwards compatible, and non-destructive by default;
- use the current Forge SQL migration SDK / migration runner recommended by Atlassian, not a home-grown schema-on-every-request mechanism;
- make migration execution observable and safe across fresh installs and upgrades.

# SECURITY AND PERMISSIONS

Create a written threat model before implementing privileged flows.

Roles:
- **Commitment Editors:** can create/edit/activate/waive commitments, change ARR/consequence, manage links, and access full commercial data.
- **Jira viewers / delivery users:** can see operational commitment context only where Jira permissions allow; must not receive ARR or restricted contract data from the backend.
- **JSM customer:** can only view/confirm/report a gap for their own acceptance request and must not see internal commercial data.
- **Admin:** can configure installation settings and editor group.

Non-negotiable controls:
- authorization enforced in backend services/resolvers/actions, not just hidden UI controls;
- check the editor group server-side on every read/write that involves ARR or commercial-sensitive fields;
- for non-editors, omit ARR from the API response entirely;
- treat all UI input, CSV cells, Rovo action payloads, and JSM request identifiers as untrusted;
- do not accept account IDs from the client as the identity of the current user;
- minimize OAuth scopes; request only scopes needed by an implemented module;
- use `asUser` for reads that must respect the current user's Jira permissions; use `asApp` only for app-owned writes after explicit authorization checks;
- no secrets in source control; no PII or real customer names in demo fixtures;
- never log ARR, raw contract text, email addresses, customer notes, authentication tokens, or unredacted sensitive payloads;
- logs must include correlation IDs and safe technical context only;
- implement typed errors and safe UI error messages;
- preserve append-only audit history for sensitive changes;
- validate access again in the acceptance resolver before every state mutation.

# ROVO AND MCP — SECONDARY INTEGRATION, NOT CORE DEPENDENCY

After the deterministic product loop is stable, add a Rovo Agent called **Commitment Desk**.

The agent should:
- answer “Which commitments are at risk this quarter?”;
- explain why a specific Jira issue puts promises at risk;
- run a what-if slip simulation;
- show a customer's open commitments and ARR exposure only when caller permissions allow it;
- convert pasted contract clauses into a structured **Draft** commitment for human review.

Create actions that call the same application services as the UI. Suggested actions:
- `list-commitments` (GET);
- `get-issue-impact` (GET);
- `simulate-slip` (GET);
- `get-customer-exposure` (GET);
- `propose-commitment` (CREATE, Draft only).

Expose only the four read-only GET actions through `rovo:mcp`. Keep `propose-commitment` available to the Rovo Agent, but it may create Draft records only; it must never activate, waive, change ARR, or fulfil a commitment. A human editor must approve and activate it.

Do not use Teamwork Graph in the first product release. Do not use Forge LLM calls. If MCP or Rovo is blocked, the rest of Kept must continue to work fully.

# CURRENT ATLASSIAN PLATFORM VERIFICATION — DO THIS FIRST

Before writing the manifest or importing Forge packages, inspect the latest official Atlassian documentation and the installed Forge CLI version. Do not trust stale snippets from the research PDF or prior model memory.

At minimum verify:
- supported Node.js runtime and Forge CLI compatibility; prefer the currently supported Node.js 24 runtime if the local toolchain supports it;
- current `@forge/api`, `@forge/react`, `@forge/resolver`, `@forge/events`, `@forge/sql`, and related package versions and their runtime compatibility;
- current UI Kit native rendering / resources / resolver manifest syntax for each module;
- `jira:globalPage`, `jira:issueContext`, and JSM `jiraServiceManagement:portalRequestDetailPanel` requirements;
- JSM customer-account access, `unlicensedAccess`, resolver context, `asUser`/`asApp` behavior, and request permissions;
- Forge SQL schema migration SDK, constraints, transaction support, query limits, and installation lifecycle;
- Jira issue/version events and their payloads;
- async event consumer queue syntax, retry behavior, timeout limits, and event delivery latency;
- `jira:entityProperty` indexing types, search aliases, property read/write semantics, and indexing latency;
- `jira:workflowValidator` current status, supported project types, expression semantics, and configuration requirements;
- current Rovo Agent, action, and MCP module syntax, exposure requirements, preview status, and any `app.rovo` metadata requirement that takes effect on 5 January 2027.

Create `docs/platform/ATLASSIAN_VERIFICATION.md` with the URL, last-updated date, decision, and implementation impact for each of these items. Create ADRs for any material deviation from this prompt.

Known verification points to handle carefully:
- Current Atlassian docs state Forge supports Node.js 22 and 24; use a currently supported LTS runtime rather than blindly copying Node 22 from the PDF.
- Jira trigger events are asynchronous and may take up to 3 minutes to reach the app. Do not design or advertise a guaranteed sub-2-minute recompute. Provide a pending/recomputing state and make the daily sweep reconcile missed or delayed events.
- The JSM portal request detail panel supports customer and unlicensed access but not anonymous access. Configure customer access explicitly and verify the portal caller's permissions server-side.
- The Forge workflow validator is a Preview feature. Current reference text describes use on company-managed projects; do not assume team-managed support simply because the older brief lists both. Verify against current docs and a real canary site before enabling it.
- Forge SQL has per-install databases, no foreign-key support/cascades, and strict query/DDL limits. Use the current migration runner and make every migration retry-safe.
- `rovo:mcp` is currently Preview. Atlassian documentation says `app.rovo` metadata will be required for apps defining `rovo:mcp` starting 5 January 2027. Keep this requirement tracked and include it before deploying beyond that date.

# ARCHITECTURE PRINCIPLES

Use TypeScript with strict mode, a clean separation between the pure domain and Forge-specific adapters, and small modules with explicit interfaces.

Recommended layers:
- **Domain:** entities, enums, value objects, state transitions, forecast engine, invariants. No Forge imports, no network calls, no UI imports.
- **Application:** use cases / orchestration: create/edit/activate/waive commitment, link/unlink issue, evaluate commitment, simulate slip, import CSV, create acceptance, record customer response, query exposure.
- **Ports:** interfaces for commitment repository, Jira delivery facts, JSM acceptance service, identity/authorization, queue, clock, and audit log.
- **Infrastructure:** Forge SQL repositories, Jira/JSM API clients, Forge event queue, scheduled triggers, group membership, issue-property indexing, notification writer.
- **Presentation:** UI Kit components and resolvers only; do not place business rules in React components.

Keep UI Kit native for the ledger, issue context, admin and portal surfaces unless a documented platform limitation makes a specific screen impossible. UI Kit does not provide arbitrary DOM access; do not rely on browser-only APIs, DOM manipulation, third-party charting, or CSS tricks that native UI Kit cannot support. Prefer native components and a polished, restrained Atlassian-native design.

All Forge function handlers should be thin adapters that validate context/input and call application use cases. Do not duplicate domain logic across UI resolvers, event handlers, actions, or portal resolvers.

# RECOMMENDED REPOSITORY STRUCTURE

Create and maintain a structure similar to this. Adjust only when the current Forge tooling or bundler requires it, and record why.

```text
kept/
├── AGENTS.md
├── README.md
├── CONTRIBUTING.md
├── CHANGELOG.md
├── LICENSE
├── manifest.yml
├── package.json
├── package-lock.json
├── tsconfig.json
├── eslint.config.js
├── .prettierrc.json
├── .gitignore
├── .npmrc
├── src/
│   ├── domain/
│   │   ├── commitments/
│   │   │   ├── commitment.entity.ts
│   │   │   ├── commitment.lifecycle.ts
│   │   │   ├── commitment.rules.ts
│   │   │   └── commitment.errors.ts
│   │   ├── forecast/
│   │   │   ├── evaluate-commitment.ts
│   │   │   ├── explicit-forecast.ts
│   │   │   ├── throughput-forecast.ts
│   │   │   ├── monte-carlo.ts
│   │   │   ├── status-classifier.ts
│   │   │   ├── exposure.ts
│   │   │   └── forecast.types.ts
│   │   ├── acceptance/
│   │   │   ├── acceptance.entity.ts
│   │   │   └── acceptance.rules.ts
│   │   ├── audit/
│   │   │   └── audit-event.ts
│   │   └── shared/
│   │       ├── ids.ts
│   │       ├── dates.ts
│   │       ├── money.ts
│   │       ├── result.ts
│   │       └── domain-error.ts
│   ├── application/
│   │   ├── ports/
│   │   │   ├── commitment.repository.ts
│   │   │   ├── jira-delivery.port.ts
│   │   │   ├── jsm-acceptance.port.ts
│   │   │   ├── authorization.port.ts
│   │   │   ├── queue.port.ts
│   │   │   ├── clock.port.ts
│   │   │   └── audit.port.ts
│   │   ├── commitments/
│   │   │   ├── create-commitment.ts
│   │   │   ├── update-commitment.ts
│   │   │   ├── activate-commitment.ts
│   │   │   ├── waive-commitment.ts
│   │   │   ├── link-issue.ts
│   │   │   └── unlink-issue.ts
│   │   ├── forecast/
│   │   │   ├── evaluate-one.ts
│   │   │   ├── evaluate-affected.ts
│   │   │   └── simulate-slip.ts
│   │   ├── acceptance/
│   │   │   ├── create-acceptance-request.ts
│   │   │   ├── confirm-delivery.ts
│   │   │   └── report-gap.ts
│   │   ├── imports/
│   │   │   └── import-commitments-csv.ts
│   │   └── reporting/
│   │       ├── list-commitments.ts
│   │       ├── get-issue-impact.ts
│   │       └── get-customer-exposure.ts
│   ├── infrastructure/
│   │   ├── forge-sql/
│   │   │   ├── client.ts
│   │   │   ├── migrations/
│   │   │   │   ├── index.ts
│   │   │   │   └── versions/
│   │   │   └── repositories/
│   │   │       ├── sql-commitment.repository.ts
│   │   │       ├── sql-evaluation.repository.ts
│   │   │       ├── sql-acceptance.repository.ts
│   │   │       ├── sql-audit.repository.ts
│   │   │       └── sql-settings.repository.ts
│   │   ├── jira/
│   │   │   ├── jira-client.ts
│   │   │   ├── jira-delivery-facts.adapter.ts
│   │   │   ├── issue-property-indexer.ts
│   │   │   ├── jira-comment-notifier.ts
│   │   │   └── jira.types.ts
│   │   ├── jsm/
│   │   │   ├── jsm-client.ts
│   │   │   ├── jsm-acceptance.adapter.ts
│   │   │   ├── portal-authorization.ts
│   │   │   └── jsm.types.ts
│   │   ├── authorization/
│   │   │   ├── current-user.ts
│   │   │   ├── editor-access.ts
│   │   │   └── request-access.ts
│   │   ├── events/
│   │   │   ├── issue-event.handler.ts
│   │   │   ├── version-event.handler.ts
│   │   │   └── queue.publisher.ts
│   │   └── observability/
│   │       ├── logger.ts
│   │       ├── correlation-id.ts
│   │       └── health-checks.ts
│   ├── functions/
│   │   ├── resolvers/
│   │   │   ├── ledger.resolver.ts
│   │   │   ├── issue-context.resolver.ts
│   │   │   ├── admin.resolver.ts
│   │   │   └── portal.resolver.ts
│   │   ├── actions/
│   │   │   ├── list-commitments.action.ts
│   │   │   ├── issue-impact.action.ts
│   │   │   ├── simulate-slip.action.ts
│   │   │   ├── customer-exposure.action.ts
│   │   │   └── propose-commitment.action.ts
│   │   ├── triggers/
│   │   │   ├── issue-trigger.ts
│   │   │   └── version-trigger.ts
│   │   ├── consumers/
│   │   │   ├── recompute.consumer.ts
│   │   │   └── migration.consumer.ts
│   │   ├── scheduled/
│   │   │   └── daily-reconciliation.ts
│   │   └── validators/
│   │       └── kept-workflow-validator.ts
│   ├── frontend/
│   │   ├── ledger/
│   │   │   ├── index.tsx
│   │   │   ├── pages/
│   │   │   │   ├── ledger-page.tsx
│   │   │   │   ├── commitment-detail-page.tsx
│   │   │   │   └── import-page.tsx
│   │   │   ├── components/
│   │   │   ├── hooks/
│   │   │   └── ledger.types.ts
│   │   ├── issue-context/
│   │   │   ├── index.tsx
│   │   │   └── components/
│   │   ├── admin/
│   │   │   ├── index.tsx
│   │   │   └── components/
│   │   ├── portal/
│   │   │   ├── index.tsx
│   │   │   └── components/
│   │   └── shared/
│   │       ├── components/
│   │       ├── formatters/
│   │       └── view-models/
│   └── rovo/
│       └── commitment-desk.prompt.md
├── tests/
│   ├── unit/
│   │   ├── domain/
│   │   ├── forecast/
│   │   └── application/
│   ├── integration/
│   │   ├── repositories/
│   │   ├── jira-adapters/
│   │   ├── jsm-adapters/
│   │   └── forge-handlers/
│   ├── contract/
│   │   ├── manifest.test.ts
│   │   ├── permissions.test.ts
│   │   └── event-payloads.test.ts
│   ├── security/
│   │   ├── authorization.test.ts
│   │   ├── portal-isolation.test.ts
│   │   └── arr-redaction.test.ts
│   ├── fixtures/
│   │   ├── jira/
│   │   ├── jsm/
│   │   └── commitments/
│   └── helpers/
├── scripts/
│   ├── verify-manifest.ts
│   ├── check-runtime.ts
│   └── seed-demo-data.ts
└── docs/
    ├── PRODUCT_SPEC.md
    ├── ARCHITECTURE.md
    ├── DATA_MODEL.md
    ├── FORECAST_MODEL.md
    ├── SECURITY_AND_PRIVACY.md
    ├── THREAT_MODEL.md
    ├── TEST_PLAN.md
    ├── LOCAL_DEVELOPMENT.md
    ├── FORGE_INSTALL_AND_DEPLOY.md
    ├── OPERATIONS_RUNBOOK.md
    ├── DEMO_SCENARIO.md
    ├── platform/
    │   └── ATLASSIAN_VERIFICATION.md
    └── adr/
        ├── 0001-forge-only-architecture.md
        ├── 0002-forge-sql-source-of-truth.md
        ├── 0003-forecast-model.md
        └── 0004-portal-acceptance-security.md
```

# ENGINEERING QUALITY BAR

- TypeScript strict mode; avoid `any` and unsafe casts. If an unavoidable boundary requires a cast, validate the external data first and document it.
- Runtime-validate all external payloads (Forge events, Jira REST responses, JSM responses, CSV rows, Rovo inputs) with schemas. Prefer a small validation library only if it is compatible with Forge's bundle/runtime constraints.
- Domain functions must be deterministic, pure where practical, and independently testable without Forge.
- Use integer minor currency units for ARR; never use floating-point currency arithmetic.
- Use UTC instants for event timestamps and an explicit policy for date-only contractual deadlines.
- Use pagination, bounded batches, and rate-limit-aware retries with backoff. Respect `Retry-After` where available.
- Make event handlers and workers idempotent. Assume duplicate, late, and out-of-order delivery.
- Never trust an event payload as the latest truth; re-fetch Jira data before a final evaluation.
- Make queue retries safe; use stable idempotency keys.
- Use structured logs with correlation IDs; redact sensitive fields.
- Avoid giant files, generic “utils” dumping grounds, circular dependencies, and business logic inside UI components.
- Add comments for non-obvious platform constraints, not for self-explanatory code.
- Include accessible labels, keyboard navigation, responsive layouts, clear status semantics, and polished loading/error/empty states.
- Keep demo fixtures synthetic and deterministic.

# TEST STRATEGY AND DEFINITION OF DONE

No feature is done because code compiles. It is done only when its behavior is tested and the relevant integration has been verified or explicitly marked as blocked by an external platform prerequisite.

Required unit tests:
- every lifecycle transition and forbidden transition;
- due-date/grace boundaries, status priority, and risk-margin boundaries;
- no-linked-work `UNPLANNED` threshold at 90 days;
- `DELIVERED` versus `FULFILLED` separation;
- multiple primary links and latest resolution date;
- explicit forecast aggregation;
- throughput sample eligibility (4-week minimum) and P50/P85 Monte Carlo output;
- deterministic seeded simulation;
- exposure aggregation and duplicate-customer cases;
- unknown/error conditions never becoming `ON_TRACK`;
- CSV validation, duplicates, row-level errors, and all-or-nothing/review behavior.

Required security tests:
- non-editors never receive ARR in backend payloads;
- portal requester can act only on their own request;
- unrelated JSM customer cannot inspect or mutate the commitment;
- spoofed account IDs and request keys are rejected;
- acceptance replay and duplicate clicks do not create multiple decisions;
- Rovo action inputs cannot override caller identity or permissions;
- editor group membership is checked on every privileged operation.

Required integration tests:
- Forge SQL migrations from empty schema and from prior schema versions;
- repository behavior under duplicate event processing;
- Jira event payload parsing and re-fetch logic;
- issue entity-property writes and subsequent JQL query;
- JSM request creation, portal panel rendering, confirmation, and gap-report path;
- Rovo GET actions and Draft-only proposal behavior.

Manual canary verification on a real provisioned Forge dev site:
1. Install the app fresh and run migrations.
2. Create a Draft, activate it, and link it to an epic and primary child work items.
3. Change an issue due date and a fix-version release date.
4. Confirm the event reaches the queue, the worker re-reads current Jira facts, and the evaluation changes. Set a realistic latency expectation that accounts for Forge's asynchronous event delivery.
5. Fire/replay the same event twice and confirm one state change and one notification.
6. Verify JQL aliases after entity-property indexing.
7. Test the validator only after the property is indexed and only in an isolated company-managed test workflow; confirm it does not block unrelated transitions.
8. Mark all primary linked issues Done; verify one JSM acceptance request is created for the correct delivery cycle.
9. Sign in as the intended portal customer; confirm delivery and verify Kept becomes Fulfilled.
10. Repeat with a different customer and verify access is denied.
11. Report a gap and verify the commitment returns to Active with the note and audit event.
12. Verify non-editors cannot retrieve ARR by calling backend resolvers or Rovo actions directly.
13. Re-run the daily reconciliation and confirm it repairs stale/missing derived indexes without duplicate side effects.

Before declaring a slice complete, run and report the exact commands for:
- formatting;
- lint;
- TypeScript typecheck;
- unit tests;
- integration/contract tests that can run locally;
- `forge lint`;
- manifest/package validation;
- production build/package command supported by current Forge CLI.

If a check cannot run because Forge login, a dev site, or a JSM customer account is unavailable, do not claim it passed. Mark it `BLOCKED`, show the exact prerequisite, and provide the exact command/manual steps needed to unblock it.

# IMPLEMENTATION ORDER — BUILD IN VERTICAL SLICES

Do not let the number of folders become a reason to overbuild abstractions. Create only the structure needed for each slice, but maintain the separation above.

**Slice 0 — Repository reconnaissance and platform proof**
- Inspect the existing repository before changing anything.
- Confirm Node, npm, Forge CLI, package manager, Git state, and any existing app ID.
- Read current official docs and write `ATLASSIAN_VERIFICATION.md`.
- Create product specification, architecture overview, threat model, ADRs, and implementation checklist.
- Create a valid minimal Forge app manifest using current syntax.
- Run `forge lint` and local typecheck/build.
- Record any manual Forge login or provisioned-site prerequisite without pretending it is complete.

**Slice 1 — Domain and data foundation**
- Implement types, lifecycle state machine, pure forecast engine interfaces, money/date value objects, and the seven SQL tables through versioned migrations.
- Add repository ports/adapters and migrations tests.
- Build deterministic unit tests before integrating Jira.
- Seed synthetic fixtures for tests only.

**Slice 2 — Ledger vertical slice**
- Implement backend create/list/detail/update/activate/waive use cases.
- Implement editor authorization and ARR redaction at the service boundary.
- Build the global ledger UI with create/edit/detail, filters, pagination, and useful empty/error/loading states.
- Implement CSV import with validation and review before commit.
- Add audit events for all commercially meaningful changes.

**Slice 3 — Jira linking and issue context**
- Link and unlink Jira issues with `PRIMARY`/`SUPPORTING` roles.
- Read issue permissions and Jira delivery fields safely.
- Build issue-context panel.
- Implement the pure evaluator with fixtures and explainable forecast output.
- Add what-if simulation once the normal evaluation path is reliable.

**Slice 4 — Event-driven recomputation**
- Add issue/version triggers, queue publisher/consumer, idempotency keys, coalescing, retries, and daily reconciliation.
- Re-read delivery facts before evaluation.
- Store evaluations and update the derived issue entity property.
- Add owner comments for risk-status changes with deduplication.
- Surface `RECOMPUTING` / last-evaluated time in the UI to account for asynchronous Forge events.

**Slice 5 — JQL and workflow guard**
- Verify entity-property indexing and aliases on a real site.
- Add the optional validator only after a successful isolated experiment.
- If the validator cannot safely use the derived property, keep the core product and expose a documented limitation; do not use an unsafe workaround.

**Slice 6 — JSM acceptance loop**
- Configure service desk and request type.
- Implement create-on-delivery, portal panel, requester/participant authorization, confirm, report-gap, and audit flows.
- Prove that fulfillment cannot be forged by a Jira `Done` transition alone.
- Verify both happy path and cross-customer denial on a real customer portal account.

**Slice 7 — Operations and polish**
- Add admin configuration and Health page.
- Add demo seeder/reset.
- Improve dashboards/exposure breakdown, accessibility, empty/loading/partial states, and performance.
- Add end-to-end canary instructions and operations runbook.

**Slice 8 — Rovo and MCP**
- Implement actions by calling the same application use cases.
- Add Commitment Desk agent prompt and conversation starters.
- Expose only read-only actions over MCP.
- Ensure `propose-commitment` can only create Draft records.
- Include required app metadata if current/future docs require it; track the 5 January 2027 MCP metadata change.
- Verify admin exposure toggles and real action invocation. If unavailable, keep the app fully functional and document the fallback.

# REQUIRED WORKING STYLE

1. Start by reporting what is already present in the repository and what is missing. Do not overwrite existing work blindly.
2. Produce a concise implementation plan and a checklist with `NOT STARTED`, `IN PROGRESS`, `PASS`, `FAIL`, or `BLOCKED` states.
3. Then begin implementation immediately. Do not stop after a proposal, diagram, or file tree.
4. Work one vertical slice at a time. After each slice, run its checks, fix failures, and update the checklist.
5. Prefer real integrations and real Forge primitives. Mocks are for tests only, not for pretending the product is integrated.
6. Never invent Forge manifest keys, event names, scopes, API methods, or response fields. Verify them in current official documentation and record URLs.
7. If official documentation and the research PDF disagree, prefer the latest official platform contract for implementation, preserve the product intent, and document the deviation in an ADR.
8. If an API or capability is uncertain, build a tiny isolated proof before depending on it. Do not build the whole product around an unverified assumption.
9. Never silently downgrade security or mark a blocked integration as complete.
10. Keep `README.md` current with exact setup, install, test, tunnel, deploy, and verification commands.
11. Keep `AGENTS.md` current with repository conventions, test commands, architecture boundaries, and security rules so later coding sessions remain consistent.
12. At the end of every session, report: files changed, behavior implemented, tests run and results, remaining blockers, and the exact next engineering task.

# FIRST TASK — BEGIN NOW

Inspect the repository and local toolchain. Then do Slice 0 and start Slice 1. Create the minimal valid Forge app foundation, current-doc verification record, ADRs, strict TypeScript setup, domain model, versioned Forge SQL migrations, and the first deterministic forecast/lifecycle tests.

Do not spend the first session polishing a dashboard or adding Rovo. The first proof of engineering quality is a correct domain model, safe data model, valid Forge app, and tested deterministic forecast core.

The first acceptance checkpoint is:
- repository can be installed from a clean checkout;
- Forge manifest passes current `forge lint`;
- strict TypeScript checks pass;
- migrations are idempotent and create the seven intended tables;
- lifecycle and forecast tests pass;
- no external infrastructure or outbound non-Atlassian dependency has been introduced;
- documentation identifies all platform assumptions that still require a real Forge site.

Start now.
