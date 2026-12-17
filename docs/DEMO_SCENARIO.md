# Test fixture scenario: Northwind Analytics

> **Not a product feature.** The in-app demo environment, demo clock, seeder and local preview were removed
> ([ADR 0015](adr/0015-real-product-no-demo-jsm-acceptance-automation-status.md)). This scenario now lives in
> `tests/helpers` only, as a synthetic fixture for the automated tests. Nothing below can be loaded from the app.

A reproducible, fully synthetic scenario for exploring Kept. An administrator loads it from
**Settings → Demo environment** and removes it with **Reset demo data**. Design decisions are in
[ADR 0011](adr/0011-demo-environment-clock-and-safe-reset.md).

**Status (2026-12-13):** load, reset, readiness reporting and the demo clock are verified **offline only**:
in-memory fakes, the SQLite harness and the local browser preview. Nothing here has run on a Jira site,
and no Jira project, epic or version has been created by Kept or by this work.

## The scenario

The vendor is _Northwind Analytics_. Every customer, promise and amount is fictional.

| Ref   | Customer         | Promise                               | Contract date | ARR      | Linked work       | Expected on Dec 16, 2026 |
| ----- | ---------------- | ------------------------------------- | ------------- | -------- | ----------------- | ------------------------ |
| C-101 | Acme Health      | Scheduled PDF reports                 | Jan 31, 2027  | $240,000 | PLAT-12 (primary) | On track                 |
| C-104 | Globex Logistics | Scheduled PDF reports                 | Mar 15, 2027  | $180,000 | PLAT-12 (primary) | On track                 |
| C-102 | Globex Logistics | Bulk CSV import of shipment manifests | Feb 15, 2027  | none¹    | PLAT-20 (primary) | Watch                    |
| C-103 | Initech          | Multi-currency invoicing              | Mar 1, 2027   | $95,000  | none (no plan)    | Unplanned                |
| C-105 | Umbrella Retail  | Custom report branding                | Dec 10, 2026  | $60,000  | PLAT-31 (primary) | Breached                 |

¹ The source gives no ARR for C-102. Kept shows "Not in source" and never shows it as $0.

The expected states are **not stored anywhere**. The real engine (`evaluateCommitment`) computes them
from the dates and the Jira facts, and the nine-step oracle (`tests/acceptance/demo-oracle.test.ts`)
checks them.

## Prerequisites in Jira (manual; Kept never creates them)

Kept does **not** create projects, issues or versions, and it never assumes that a project key belongs to
Kept. Create these yourself on a **development site** that holds no real customer commitments:

1. A Jira software project with key **PLAT**.
2. Two versions:
   - **4.2**, release date **Jan 15, 2027**
   - **4.3**, release date **Feb 10, 2027**
3. Three epics, which must receive these exact keys:
   - **PLAT-12**: fix version 4.2, not done.
   - **PLAT-20**: fix version 4.3, not done.
   - **PLAT-31**: status _In Progress_, with no due date and no fix version.

Jira numbers issues itself. To get these keys in a new project, create the issues in order and use
throwaway issues for the numbers in between. Kept links by key. If an epic is missing or you cannot see
it, the load reports it and does not invent a link.

Kept checks the epics read-only, **as the administrator**, using Jira's own permissions. It does not check
the version dates; they reach the forecast through the linked epics' fix versions.

## Load demo data (Jira administrators only)

1. Open the Kept global page, then **Settings**.
2. In **Demo environment**, choose **Load demo data**.

What the load does:

- **Refuses to start** if any of the references C-101…C-105 is held by a record the seeder did not create,
  for example a real commitment. Nothing is written. Use a separate development site.
- Turns on the **demo clock at Dec 16, 2026**, unless an administrator already chose a date.
- Sets the vendor name to _Northwind Analytics_, unless a vendor name is already set.
- Creates the five rows. They are owned by the administrator who loaded them; the browser cannot choose
  an owner. Each row carries both server-controlled markers.
- Links each row to its epic, as the administrator. Rows already linked are left alone.
- Writes the derived `kept-commitments` issue property.
- Evaluates every row with the engine.

The result lists created, already present, repaired and failed rows, and readiness lines:

| Line                                | Meaning                                                              |
| ----------------------------------- | -------------------------------------------------------------------- |
| Demo data loaded                    | at least one row was created in this run                             |
| Demo data already loaded            | everything was already in place; nothing was written                 |
| Jira artifacts configured           | PLAT-12, PLAT-20 and PLAT-31 are visible to the administrator        |
| Jira artifacts missing: …           | those epics do not exist or are not visible; their rows are unlinked |
| Property synchronization pending: … | the issue property write failed; the daily repair retries it         |
| Demo setup incomplete               | any of the above failed; the message is a warning, never green       |

Loading is idempotent:

- A second or third load creates nothing and adds no link, property write or audit event.
- An interrupted load is repaired by the next one: missing links are added and the rows are evaluated.

## The demo clock

The demo clock is a setting (`demo_clock_date`). It never changes the real clock.

- **Synthetic records only.** Only the seeded rows are evaluated "as of" the demo date. Genuine
  commitments always use the real day in the configured time zone.
- **Real timestamps.** Every audit event, evaluation time, link time and decision keeps the real instant.
- **Visible.** While the clock is on, every Kept page shows **DEMO CLOCK — SYNTHETIC DATA ONLY** with the
  date. A synthetic record evaluated on another real day reads, for example,
  "Feb 20, 2027 · as of Dec 16, 2026 on the demo clock".
- **Your choice of date.** Set a date between 2000-01-01 and 2100-12-31, or turn the clock off, in
  Demo environment. Every change is validated and audited like any other setting.

## Reset demo data (Jira administrators only)

**Reset demo data** asks for confirmation:

> **Reset demo scenario?** This removes only synthetic commitment records created by Kept's demo seeder.
> Real customer records and unrelated Jira resources will not be deleted. [Cancel] [Reset demo data]

What reset does:

- Removes a row only when **both** markers hold: the server-set synthetic flag, and the id the seeder
  derives from the reference and the current generation. The SQL delete repeats `is_synthetic = 1`.
  Customer names and titles are never used to decide.
- Soft-removes the removed rows' links. Recomputes the issue property from what remains, so an epic shared
  with a real commitment keeps that commitment.
- Writes one `DEMO_RECORD_REMOVED` audit event per row, with a deterministic id, so a retried reset never
  duplicates them.
- Turns the demo clock off. Clears the vendor name only if the seeder set it and nobody has changed it since.
- Moves to the next **generation**, so a reload creates the same five references under new ids and never
  inherits history.

What reset never touches:

- genuine commitments;
- Jira projects, issues, epics or versions;
- earlier audit history;
- other settings.

Evaluations, notification claims and acceptance rows of removed demo rows stay in their append-only tables.
No screen shows them again.

If a step fails, the result says which rows and why. The generation does not move, and running Reset again
finishes the job. A JSM acceptance request created while running the demo stays in JSM; delete it there by
hand if needed.

Load and reset never run at the same time: a lease lock (5 minutes, released at the end) makes the second
caller wait with "A demo load or reset is already running".

## Running the nine-step demo

`tests/helpers/demo-world.ts` replays the script on the real application code, through this same
administrator load, with simulated Jira events. `demoAtStep(n)` builds the state at step _n_. The local
preview (`npm run preview`) uses the same load.

## Not verified

- Load and reset on a live Jira and Forge SQL site.
- The issue-property write as the app.
- How the "Demo scenario" tag and the banner render in real UI Kit.

All BLOCKED: no development site yet.
