# ADR 0015 — Real product only: demo removed, JSM acceptance, evidence-based Automation Center

Status: accepted (2026-12-17). Supersedes [ADR 0011](0011-demo-environment-clock-and-safe-reset.md).

## Context

Kept had grown a demo environment: a seeder (Northwind, C-101..C-105), a settable demo clock, a reset,
simulated Jira events and a browser preview with in-memory backends. None of it can exist in a Marketplace
app that people run on real Jira data, and a fresh install must show a calm empty state, not invented
customers.

## Decisions

1. **No demo in the app.** The seeder, demo clock, demo reset, `getDemoStatus`/`loadDemoData`/`resetDemoData`,
   the demo banner and tags, and the whole `preview/` build are deleted. "Today" is always the real clock in
   the site's time zone (`deps.clock.today()`). The synthetic five-commitment scenario moved to
   `tests/helpers/seed.ts` and is a test fixture only.
2. **Schema stays.** `isSynthetic` and the `DEMO_RECORD_REMOVED` audit type remain, because shipped
   migrations and stored audit rows are never edited. Production code never sets them.
3. **Real Jira discovery.** Projects (`/rest/api/3/project/search`) and issues (project-scoped JQL) are
   searched as the invoking user, so Jira permissions apply. Results carry key, summary, type, status,
   assignee, due date, fix versions and parent. Sprint, reporter and child issues are **not** implemented.
4. **Customer acceptance through a JSM portal panel.** The module `jiraServiceManagement:portalRequestDetail`
   shows Confirm delivery and Report a gap (reason required) on the customer's own request. The request is
   raised by the app (`asApp`, `raiseOnBehalfOf`) in a service desk and request type an administrator
   chooses; each Kept customer maps to a portal customer account id. Customer text is an allow-list: no ARR,
   forecast, owner or issue key. Jira "Done" never means Fulfilled; only the customer's answer does. New
   scopes: `read:servicedesk-request`, `write:servicedesk-request`.
   - Customers can only open the panel when the app's distribution status is "Sharing". The app cannot check
     this; the Automation Center says so.
   - Contacts live in `settings` under `contact:<uuid>` (the setting key is VARCHAR(64), so the customer key
     is hashed).
5. **Automation Center, evidence only.** `getAutomationStatus` (administrators) derives each automation's
   state from stored evidence: inbox counts by type and state, notification and acceptance counts, and two
   run records (`last_sweep`, `last_migration`: counters only, written when a run finishes). States are
   Working (evidence seen), Waiting for first activity, Needs attention, Needs setup. A manifest entry alone
   never produces "Working". The response contains counts, error codes and timestamps, never payloads,
   contract text, ARR or emails. It also lists what is **not** automated, so nothing is implied.
6. **Empty states.** The Risk page says "No commitments yet" when `tracked` is 0, instead of "Nothing needs
   attention".

## Not built (stated, not hidden)

- Owner messages for upcoming deadlines, long-waiting acceptance requests, sync failures and customer gap
  reports. A gap report is audited and the commitment is re-evaluated, but the owner is not messaged.
  Adding a notification kind needs a new idempotency key in `notification_dedupe`, which is a data-model
  change that was not made in a hurry.
  _Update (2026-12-19, [ADR 0022](0022-gap-reported-hold-until-redelivery.md)): a gap report now also
  holds the commitment open until the work is delivered again; the owner is still not messaged._
- Sprint, reporter and child-issue discovery.
- A Won't-Do validator and a Jira workflow validator.

## Verification status

Everything above is verified **locally only** (fakes and a SQLite harness). Not yet run on Forge or a Jira /
JSM site: the portal context shape, the customer account id in the resolver, the JSM `searchTerm` lookup used
for idempotency, `raiseOnBehalfOf` as the app, the request type's required fields, the browser owner picker,
and the event, queue and scheduled-trigger delivery. Each needs a live run on a development site.

## Consequences

- Smaller bundle and one code path for production and tests.
- A fresh install has no data and no hidden state; administrators finish JSM setup before acceptance works.
- The status page can show "Waiting for first activity" for a long time on a quiet site. That is honest, not
  a fault.
