# ADR 0024 — Personal-data reporting and erasure of closed accounts

Status: accepted (2026-12-22). Implementation authorized by the product owner for development; the
production deploy needs separate approval. Builds on [ADR 0002](0002-forge-sql-source-of-truth.md),
[ADR 0006](0006-audit-outbox-no-transactions.md) and [ADR 0009](0009-event-pipeline-and-notification-outbox.md).

## Context

Kept stores Atlassian account IDs. It stores no names, emails or avatars; the UI asks Jira for a
display name when it shows one. The IDs live in:

| Table / value                 | Where                                                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `commitment`                  | `owner_account_id`, `created_by`, `updated_by`, `pending_audit` JSON                                         |
| `commitment_link`             | `created_by`, `removed_by`                                                                                   |
| `acceptance`                  | `customer_account_id`, `decided_by`                                                                          |
| `audit_event`                 | `actor`, and inside `before_json` / `after_json`, including the `contact:<uuid>` values of a Settings change |
| `settings`                    | `updated_by`; `contact:<uuid>` values; `discovery:<id>` JSON (`by`)                                          |
| `notification_dedupe.payload` | owner to @mention                                                                                            |

Checked to hold none: `evaluation.inputs_snapshot` (only whether an issue is assigned),
`event_inbox.payload` (issue, project and version IDs, changed field names) and the
`kept-commitments` issue property (count, earliest due date, worst status).

Atlassian's user privacy guide requires every app that stores personal data to report the account
IDs it stores through the Personal data reporting API, once per cycle (7 days by default), with the
age of the data; to erase the data of accounts reported `closed`; and to refresh or erase on
`updated`. Kept did none of this, and the Developer Console's personal-data declaration cannot be
answered truthfully without it.

## Decision

1. **Scope.** The manifest requests `report:personal-data`. This is a new scope, so the deploy is a
   new major version; existing installations must be upgraded (admin consent) before reporting works.
   Until then the report call fails and nothing is marked reported.
2. **Registry.** Migration `v019_create_account_reference` adds
   `account_reference(account_id, stored_since, last_reported_at)`. Additive and idempotent.
3. **Scan, not hooks.** A daily job reads every location above and registers IDs it has not seen,
   with the oldest time of a row that references them. The first run is the backfill. Registry
   entries whose ID is no longer stored anywhere are deleted (nothing left to report). Scanning the
   data itself keeps the registry complete by construction: a new write path cannot forget to
   register. The cost is one read of those tables per day.
4. **Report.** The job sends the IDs that were never reported or were last reported 7 days ago (less
   a 6-hour margin, because the daily trigger's start time varies and a run that falls minutes short of
   day 7 would otherwise push the ID to day 8),
   oldest first, at most 500 per run, as `{ accountId, updatedAt: stored_since }` through
   `privacy.reportPersonalData` (the Forge helper batches by 90). The answer is validated; entries for
   IDs Kept did not send, or with an unknown status, are ignored.
5. **`closed`.** The ID is replaced everywhere by the tombstone `system:erased-account`, one statement
   per location (Forge SQL has no transactions; every statement is idempotent):
   - plain columns are set to the tombstone where they equal the ID;
   - JSON values are rewritten only where a whole JSON string equals the ID, plain (`"id"`) or nested
     as JSON in a string (`\"id\"`), so free text and longer IDs are untouched;
   - the customer contact mapping that points at the ID is deleted (the customer must be re-mapped);
   - commitment updates move `row_version`, so a save based on the old row fails its compare-and-set
     instead of writing the ID back;
   - outboxes (commitment and settings) are rewritten before `audit_event`.
     Then the registry entry is deleted. If any statement fails, the entry stays registered and
     unreported, so the next run reports it again and repeats the erasure.
6. **`updated`.** Kept keeps no profile data, so there is nothing to refresh. `stored_since` is set to
   now, so the next report asks only about changes after this refresh.
7. **Logs.** No account ID is logged. The logger drops any key containing `account`, `actor` or
   `owner`, and the one log line that passed an account ID (`authz.editor_check_failed`) no longer does.
8. **Product behaviour after erasure.** A commitment whose owner was erased shows "Erased account";
   no owner notification is sent for it (the notifier refuses the tombstone); an Editor can assign a
   new owner. Audit history keeps every event; only the identity in it becomes the tombstone.

### Audit trail exception

[ADR 0006](0006-audit-outbox-no-transactions.md) treats `audit_event` as append-only. Erasure of a
closed account is the single permitted rewrite of existing audit rows, limited to replacing the
account ID with the tombstone. No event is deleted and no other field changes.

## Guarantees and limits

- Each stored ID is reported about once per 7-day cycle while it is stored (never earlier than 6 hours
  short of a full cycle).
- A closed account's ID is erased from every location listed above within one daily run of the
  answer, or retried daily until it is.
- Self-healing race: if a concurrent write stores an erased ID again (for example an outbox copied
  between two erase statements), the next scan registers it again, Atlassian answers `closed` again
  and it is erased again.
- The Forge helper does not expose the `Cycle-Period` response header, so the default 7 days is used.
- A run reports at most 500 accounts; beyond about 3,500 stored accounts a cycle takes longer than
  7 days for some of them.
- Uninstall: the app has no uninstall hook; Forge deletes the installation's Forge SQL data
  (soft delete, then deletion) as documented by Atlassian.
- No fixed Atlassian test account exists for `updated`; that path is unit-tested and was seen live
  only on real development accounts that Atlassian answered as `updated`.

## Known limits (from the pre-release audit, 2026-12-22)

Two independent fresh-context audits found one high-severity gap and it is fixed: a Settings change
records a portal contact as `{ changes: { "contact:<uuid>": "<accountId>" } }`, a key the scan did not
treat as account-bearing, so a contact that was re-mapped away survived only in audit history, never
registered, never reported and never erased. `contact:<uuid>` keys are now account keys, with tests for
the audit row and the Settings outbox. The audits also raised items that are not fixed in this release:

- **One failing batch fails the run.** The Forge helper sends all batches of 90 together and rejects
  if any answers with an error. Nothing is marked, so the same IDs are sent again the next day. The CSV
  import accepts any owner string of account-ID shape, so a made-up owner can be among them. On
  2026-12-22 two such placeholder strings (QA contacts that survived in audit history) were sent in one
  batch and Atlassian answered without an error, so an unknown ID does not by itself fail a batch; other
  failure causes (a 429, an outage) still do. Follow-up: send batches one at a time and set aside a
  batch that keeps failing.
- **Scan cost grows with `audit_event`.** JSON pages use `LIMIT/OFFSET`, so a very large history can
  exceed the 300 s function timeout, and a row deleted while paging can be missed for one run. Not
  measured on TiDB. Follow-up: keyset paging.
- **Live TiDB evidence for JSON erasure (development 3.3.0, 2026-12-22).** A temporary, never-committed
  probe ran the real `SqlPersonalDataStore.erase` against synthetic IDs: an ID inside plain JSON in
  `audit_event` and an ID inside JSON stored in a JSON string (the Settings outbox) were both replaced
  by the tombstone, a longer ID sharing the same prefix was left alone, the outbox stayed valid JSON,
  and the probe rows were deleted again. The same run found, on real data, the closed test account that
  survived only in a Settings-change audit row, and erased it (see Verification).
- **A pending Settings change that carries an erased contact** can be redone after the erase and write
  the tombstone as a contact; JSM then refuses the request and nothing is exposed.
- **Free text is not scanned.** An account ID that someone types into a note, a reason or the discovery
  JQL is not registered, reported or erased. JSON-looking free text is deliberately not opened either:
  only the audit outbox fields `beforeJson` and `afterJson` are read as JSON-in-a-string, one level deep,
  because a customer's note must not be able to plant IDs into the registry (found by the re-audit).
- **Before migration v019 exists** (a fresh install, before the migration job has run) the job fails once
  a day until it does; nothing else is affected.

## Verification

Unit and SQL tests (SQLite harness, not TiDB) cover registry backfill and age, due selection,
closed erasure in every location, untouched neighbours, idempotence, refused non-account values, the
`updated` restart, report failure and erase failure. Live verification on the development site used
Atlassian's designated test accounts (active `5be24ad8b1653240376955d2`, closed
`5be24ba3f91c106033269289`) as owners of two Draft commitments. Result on 2026-12-22: the closed
account was erased (tombstone, `row_version` moved, registry entry removed) and was not reported again,
the active account was kept, three real accounts answered `updated` had their age restarted, and later
runs reported nothing until the 7-day cycle is due. Report and erase failures were not forced live.
A second live check on 2026-12-22 (development 3.3.0) covered the re-mapped contact: the closed test
account was mapped as a customer's portal contact through Settings and re-mapped to the active test
account, so it survived only in a `SETTINGS_CHANGED` audit row. The next run registered it (together
with two placeholder contacts from earlier QA), reported all three, received `closed` for the test
account and replaced it in that audit row; afterwards no `audit_event` or `settings` row held it, it
was gone from the registry, and the following run reported nothing and did not re-register the
tombstone. The record is in `docs/IMPLEMENTATION_CHECKLIST.md`.

## Alternatives considered

- **Register at every write.** Rejected: more than ten write paths would each need a call, and one
  missed path silently breaks completeness. The scan finds every stored ID by construction.
- **Delete rows of closed accounts.** Rejected: it would destroy commitments and audit history of
  other people. Replacing the identity keeps the record and removes the person.
- **Hash the ID instead of a tombstone.** Rejected: a hash of an account ID is still linkable.
