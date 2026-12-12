# ADR 0009 — Event-driven recomputation, notification outbox and recovery

Status: accepted (2026-12-12). Supersedes the "notification failure blocks the commit" part of
[ADR 0005](0005-recompute-pipeline.md). Builds on ADR 0006 and ADR 0007.

## Pipeline

```
Jira event ─▶ trigger fn (one per event) ─▶ normalise + relevance ─▶ event_inbox row (INSERT IGNORE)
          ─▶ Queue.push (recompute-queue) ─▶ consumer ─▶ claim inbox row (CAS)
          ─▶ affected commitments (links, parent, version search) ─▶ recomputeCommitment each
             (fresh Jira facts, evaluate(), audit, evaluation row, lifecycle, notification, property)
          ─▶ inbox COMPLETED (+ stage timings)
```

Subscribed (manifest): `avi:jira:updated:issue`, `deleted:issue`, `updated:version`, `released:version`,
`unreleased:version`, `deleted:version`, `merged:version`. Not subscribed, deliberately: `created:issue`
(a new child under a linked epic is picked up by the next related event or the daily sweep),
`issuelink` events and `moved`/`archived`/`unarchived` versions (Kept reads none of them). No new scope:
the events and the comment API use `read:jira-work` / `write:jira-work`, already granted.

## Decisions

1. **Event names come from the manifest wiring**, one function per event; the payload's own type is never
   trusted. Payloads are validated at runtime and reduced to a versioned contract (ids, changed field
   _names_, flags). No summary, description, user or customer data is stored or queued.
2. **Relevance by changelog.** Relevant fields: status, resolution, duedate, fixVersions, versions,
   parent/epic association, project/key. A missing, malformed or unreadable changelog is treated as
   RELEVANT (conservative). `selfGenerated` events are inspected, not blindly dropped: with no relevant
   field they end here (this is what stops a property-write loop; Kept also never writes a field it
   reads); with a relevant field they are processed and flagged.
3. **Fingerprint** = sha-256 of `{event, issueId, versionId, mergedVersionId, changelog.id, timestamp}`
   (5-minute receive bucket only when both are missing). Atlassian documents no universal event id;
   duplicate delivery therefore collapses on the fingerprint, and every downstream step is idempotent
   anyway.
4. **Durable inbox** (`event_inbox`, migration v010): PENDING → QUEUED → PROCESSING → COMPLETED, with
   RETRY_PENDING and FAILED_PERMANENT. `claimProcessing` is a compare-and-set (15-minute lease), so two
   workers cannot run one event. Queue refusal keeps the PENDING row, is logged and THROWS from the trigger;
   the daily sweep pushes every stalled row again and purges finished rows after 14 days.
5. **Worker.** Resolves affected commitments from persisted links (works for deleted issues), the issue's
   parent (one app-level Jira read) and, for version events, `fixVersion = <id>` (ids + parents). If a
   version cannot be mapped (deleted/merged away/unreadable/too many issues) it re-evaluates every open
   commitment rather than miss a change. Each commitment is recomputed independently with its own facts.
   Any transient failure keeps the event retryable; it is completed only when all commitments succeeded.
6. **Retry contract** (verified, async-events API): consumer returns `new InvocationError({retryAfter,
retryReason})` (the SDK constructor returns the plain `{_retry, retryOptions}` object; `retryAfter` is
   capped at 900 s). Throttling uses `FUNCTION_UPSTREAM_RATE_LIMITED`, other transients
   `FUNCTION_RETRY_REQUEST`. Backoff `5·2^attempt` s, at most 6 attempts, then FAILED_PERMANENT. Invalid or
   unknown messages are permanent and are not retried. `@forge/events` is 3.0.12; the manifest uses the
   `function` consumer form.
7. **Audit before commit point.** In `recomputeCommitment` the transition's audit event (deterministic id)
   is written BEFORE the evaluation row, which is the commit point (the previous status is read from it).
   Reversed, a crash between the two leaves a committed evaluation, no audit event, and a retry that sees
   no transition. Trade-off: until the evaluation lands the trail can name a transition the cache has not
   taken; the retry or the daily sweep closes it. (Commitment edits, links and settings keep ADR 0006/0007.)
8. **Notification outbox** (migration v009: `notification_dedupe.payload`). The claim row stores the whole
   notification (no ARR). Order: claim → audit → evaluation → lifecycle → DELIVER → mark SENT. A failure
   after the claim releases it for immediate retry; a failure after the commit never undoes the transition,
   the row stays unsent and the next run or the repair delivers it from the stored payload. Delivery is
   attempted only after the transition and its audit exist.
9. **Policy** (`domain/forecast/notification-policy.ts`): WORSENED → AT_RISK/BREACHED/UNPLANNED;
   UNVERIFIED → UNKNOWN only for PERMISSION_DENIED / INSUFFICIENT_EVIDENCE / NO_LINKED_WORK (transient
   Jira trouble never notifies); RECOVERED → ON_TRACK/WATCH/DELIVERED from AT_RISK/BREACHED/UNPLANNED;
   nothing else, and nothing without a real transition. **Key** = (commitment, from, to, site day): a replay
   or same-day flap is one notification; the same transition on a later day, or after a recovery on a
   later day, is a new one. (A same-day AT_RISK → recovery → AT_RISK is intentionally suppressed.)
10. **Comment delivery guarantee: at-least-once with reconciliation, not exactly-once.** Jira has no
    idempotency key for comments. Before posting, the notifier lists the issue's latest 100 comments and
    reuses one carrying the marker `Kept ref kept-<16 hex>`; if the listing fails it throws instead of
    posting blind. Residual duplicate window: a comment not yet visible to the listing, or >100 newer
    comments. SENT is recorded only after the notifier reports delivery. INVALID_OWNER / NO_TARGET are
    abandoned (never retried) and audited once; other failures retry up to 5 claims, spaced by the 5-minute
    lease, then stop (audited once as DELIVERY_ERROR).
11. **Property sync** (migration v011 `issue_property_sync`): mark dirty → write `kept-commitments` → clear
    only if the mark is unchanged. A failed or interrupted write leaves the mark; the daily repair works
    through it. It never rolls back a persisted transition.
12. **One scheduled trigger.** The daily sweep carries every repair (audit outbox, settings slot, inbox,
    notifications, properties) and stays the safety net, not the primary path. A 5-minute drain trigger
    could shorten recovery after a queue outage from ≤ 1 day to minutes; it is not added without the owner's
    decision (the platform allows one `fiveMinute` trigger).

## Consequences / honest limits

- **Latency.** Forge delivers product triggers with up to ~3 minutes of delay (documented) and retries back
  off up to 15 minutes, so a "within two minutes" target cannot be guaranteed. The pipeline records
  event→trigger, queue wait, worker time and end-to-end per event (`event_inbox.timings`, logs
  `worker.completed`). Measured so far only against a fake clock; real figures need a site.
- Comments carry the customer name, reference, title and dates (no ARR) and are visible to everyone who can
  see the issue, including people without access to Kept.
- Not verified live: trigger delivery, changelog item field names (`field` vs `fieldId`), version event
  payload shape, `fixVersion = id` JQL, `parent` on child issues, comment listing order, `INSERT IGNORE` /
  `DELETE ... LIMIT` behaviour on TiDB, queue push errors, `concurrency` keys.
