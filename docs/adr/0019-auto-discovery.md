# ADR 0019 — Auto-discovery: suggested Jira issues, decided by an editor

Status: accepted (2026-12-18). Verification: local only (see below).

## Context

Every commitment in Kept was typed in by hand or imported from CSV. Teams already mark customer promises in Jira
(a label, a custom date or customer field), so promises were missed until someone remembered to record them.
Discovery suggests those issues. It must not invent contractual facts, must not create commitments on its own,
and must not need a schema change, a new scope or a new Forge module this close to submission.

## Decisions

1. **Rules, set by a Jira administrator.** Stored as one validated JSON value under the settings key
   `discovery_rules` and saved through `updateSettings`, so the change is audited by the existing settings outbox
   (`SETTINGS_CHANGED`) and the key is in its redo allow-list. Signals (any one selects an issue): a label, a
   contract-date custom field that is set, a customer custom field that is set, or extra JQL. Projects and issue
   types only narrow the signals. Only `customfield_N` ids are accepted for fields, so the Jira due date can never
   be configured as the contract date. Extra JQL is at most 500 characters, without control characters or
   `ORDER BY`. Enabled rules with no signal are refused. Stored rules are re-validated on every read; a damaged
   value reads as "not configured".
2. **Pull, not push.** The inbox runs the rules' JQL when an editor opens it, through
   `/rest/api/3/search/jql` as that user (`asUser`), so Jira's own permissions decide what is listed. At most 50
   issues, most recently updated first; "Jira has more" is shown when it does. No `jira:issueCreated` trigger,
   no stored candidate table, no background job.
3. **Only decisions are stored.** Per issue, settings key `discovery:<issueId>` holds
   `{state, issueKey, by, at, reason, commitmentId}` with states OPEN, APPROVING, APPROVED, REJECTED, DISMISSED.
   Every write is compare-and-set on the previous value, so two editors or a double click cannot both win.
   The inbox reads all decisions in one bounded `IN` query (`SettingsRepository.getMany`).
4. **Exactly one commitment per approval.** Approval claims APPROVING (CAS) with a pre-minted commitment id,
   creates the commitment from the editor's form with that id, links the issue as PRIMARY, optionally activates
   it, then moves the decision to APPROVED and appends `DISCOVERY_APPROVED`. An approval that crashed (APPROVING
   older than 10 minutes) is finished with the commitment it already created, never a copy; a fresh APPROVING
   is a conflict. An issue already linked to any other commitment is refused. A form the server rejects
   releases the claim so the editor can correct it. Once active, the commitment goes through the one forecast
   pipeline like any other.
5. **No fabricated data.** The form is pre-filled only from mapped Jira fields: customer from the customer field,
   contract date from the contract-date field, title from the summary. A blank stays blank and must be typed by
   the editor; ARR is never pre-filled. A contract-date value that is not a date is flagged "unreadable" and
   not used. The Jira due date is shown for context and labelled "not used".
6. **Reject, dismiss, reopen.** Reject needs a reason (5–500 characters, newlines allowed, no other control
   characters); dismiss does not. Both can be reopened. Approved suggestions cannot be changed here. Each
   decision appends `DISCOVERY_REJECTED`, `DISCOVERY_DISMISSED` or `DISCOVERY_REOPENED` with `commitmentId` null.
7. **Who may do what.** The inbox and every decision are for editors only and are callable only from the global
   page module (ADR 0020: new API functions are closed to the issue panel and the portal by default). Opening the inbox writes nothing and mints no ids (tested with the read-only guard). Rules are
   admin-only through Settings.

## Rejected alternatives

- **A `discovery_candidate` table filled by a `jira:issueCreated` / `jira:issueUpdated` trigger.** It would show
  candidates without anyone opening the inbox, but it needs a migration, a new trigger module and app-level
  (`asApp`) search, which would list issues to editors that their own Jira permissions hide. Not done without a
  separate proposal and approval.
- **Creating commitments automatically.** A label is a hint, not a contract. Every commitment still needs a
  person to confirm the customer and the contractual date.

## Consequences

- Candidates are not audited (they are not stored). Decisions are.
- Large sites see the 50 most recently updated matches; narrowing the rules is the remedy.
- No new scope (`read:jira-work` already covers search), no migration, no new dependency, no manifest change.

## Verification status

Service, rules, adapter, repository and view-helper tests pass locally. Not yet run against a real Jira site.
