# ADR 0017 — Proof Pack: a printable, allow-listed, ARR-free evidence report

Status: accepted (2026-12-18). Verification: local only (see below).

## Context

When a customer asks "did you keep your promise?", the answer is spread across the commitment, its forecast
history, Jira work, the customer's acceptance and the audit trail. A person needs one document they can print
or save, and that is safe to hand to someone outside the team.

## Decisions

1. **A dedicated DTO built from an allow-list.** `getProofPack` copies named fields into a new `ProofPack`
   object. It never spreads a stored row, so a field added to storage later cannot leak into the report.
2. **The same pack for every role, and no ARR.** The pack excludes ARR, consequence text, `sourceRef`,
   customer organisation id, internal reasons, customer gap notes and raw audit payloads. Viewers can open it.
3. **Three facts, kept apart.** _Forecast_ (what Kept expects), _actual delivery_ (Jira work resolved, with the
   date) and _customer acceptance_ (the customer's own answer) are separate sections. Jira resolution is
   labelled "not customer acceptance" and never marks a promise fulfilled.
4. **History is preserved.** The original contract date is the first renegotiation's "from" date. A
   price-only change is worded "Commitment terms changed" and shows no amount.
5. **Audit wording is fixed per event type** from an allow-list (`SHOWN`). Notification, settings and
   reset events are left out. Customer actors carry no account id.
6. **Partial packs are labelled.** Sections are AVAILABLE or UNAVAILABLE and the pack is COMPLETE or
   INCOMPLETE. A Jira outage marks the evidence section unavailable and says so; it is never shown as "no
   evidence". The audit section reports truncation.
7. **Drafts have no pack.** A draft returns a validation error; an unknown id returns not found.
8. **Printing is the browser's native print only.** The Print button calls `window.print()` and the screen
   says it does not create a PDF. No PDF library, no new dependency. A print stylesheet hides navigation and
   buttons, forces a light palette even under a dark Jira theme, repeats table headers and avoids breaking
   rows. An embedded page may block printing; the screen says that and suggests opening Kept in its own tab.
9. **No new schema, scope or dependency.**

## Not built

Server-side PDF, e-mailing a pack, a bulk export of packs, a customer-facing share link.

## Verification status

Allow-list, ARR absence, role parity, wording and partial-outage behaviour are tested locally. **Not yet
verified:** `window.print()` inside the Jira iframe, and how the print rendering looks in a real browser.
