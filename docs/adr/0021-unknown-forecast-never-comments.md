# ADR 0021 — An Unknown forecast never posts a Jira comment; comments name C-### and stay internal

Status: accepted (2026-12-19). Narrows decision 9 of [ADR 0009](0009-event-pipeline-and-notification-outbox.md).
Verification: local tests; live behaviour recorded in the QA report.

## Context

ADR 0009 announced a change to UNKNOWN ("UNVERIFIED") to the owner when the cause needed a human
(permission lost, no usable dates, no linked work). Live QA on the development site showed the cost: a
tester removed a due date and a fix version from a linked issue and Kept then commented on that same issue
that the promise "can no longer be verified". Nobody asked for that comment, the person who caused it
already knew, and the comment put the customer name, title and dates on the Jira issue.

The same QA run found the comments named the commitment `K-06B159A4` (the hidden fallback handle) while
every screen shows `C-101`, and that a comment on a Jira Service Management request is public to the
customer unless it is marked internal.

## Decisions

1. **No notification for any change to UNKNOWN**, whatever the reason. The policy is two kinds only:
   WORSENED (to At risk, Breached or Unplanned) and RECOVERED (back from one of those). Unknown stays
   visible where people already look: the ledger risk filter, the Protection Center evidence gaps, the
   detail page "Next step", and the Automation page.
2. **Everything else about notifications is unchanged**: one notification per (commitment, from, to, site
   day), the claim/audit/commit/deliver order, reconciliation by the `Kept ref kept-…` marker, retries and
   the daily repair. A repeated Jira event, a manual re-evaluation of the same change and a repair run each
   leave exactly one comment.
3. **A stored `UNVERIFIED` payload is not accepted** by `parseNotification`; the repair abandons it
   instead of posting. (None exist on the development site's pending list; the rule is for safety.)
4. **Comments name the commitment by its C-### reference** (`commitmentReference(id, reference)`); the
   K-XXXXXXXX handle remains only the fallback for a row without a reference.
5. **Comments are posted internal** (`properties: [{ key: 'sd.public.comment', value: { internal: true } }]`),
   so a portal customer on a service-desk request never sees them. The property has no effect on other
   project types. No new scope: it is part of the existing `write:jira-work` comment request.

## Not changed

The comment still carries customer name, reference, title, dates, the engine's explanation and the next
action, for the owner it @mentions. Everyone who can browse the issue can read it, as before; this is the
same information every Jira user with app access sees in the ledger (ARR is never included).

## Consequences

- Owners are no longer pinged when a promise merely loses its dates. They find it in the Protection Center.
- If a future requirement wants an opt-in Unknown reminder, it should be a setting, not the default.
