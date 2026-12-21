# ADR 0023 — Acceptance request creation is claimed, fenced and never blindly retried

Status: **APPROVED. Development implementation and live verification COMPLETE (L0–L5 PASS). Staging and
Production have not been verified.** (final approval 2026-12-19; live verification completed 2026-12-21,
recorded in the J3 note of [the implementation checklist](../IMPLEMENTATION_CHECKLIST.md)). The owner approved
D1 to D10 and the exact additive schema v014 to v018. At approval the implementation was development-only: no
manifest, scope, package, staging or production change, no commit, no push. Resolves finding **J3**
left open by [ADR 0022](0022-gap-reported-hold-until-redelivery.md). Builds on
[ADR 0015](0015-real-product-no-demo-jsm-acceptance-automation-status.md). J3 was **not complete**
until the live development verification (L0 to L5) had passed; unit tests alone did not close it.

## Final approval (2026-12-19) and implementation notes

The schema, exactly as approved (append-only, one idempotent statement each):

```
v014: ALTER TABLE acceptance ADD COLUMN IF NOT EXISTS claim_token CHAR(36) NULL
v015: ALTER TABLE acceptance ADD COLUMN IF NOT EXISTS claim_expires_at DATETIME(3) NULL
v016: ALTER TABLE acceptance ADD COLUMN IF NOT EXISTS attempt_count INT NOT NULL DEFAULT 0
v017: ALTER TABLE acceptance ADD COLUMN IF NOT EXISTS request_marker CHAR(12) NULL
v018: CREATE UNIQUE INDEX IF NOT EXISTS uq_acceptance_marker ON acceptance (request_marker)
```

| #   | Final decision                                                                                                                                                                                                                                                                                                                                                                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D7  | **Strict.** No automatic retry after dispatch. `REQUEST_REFUSED` for authoritative refusals (400, 401, 403, 404, 422, 429), `REQUEST_OUTCOME_UNKNOWN` for every ambiguous outcome. An Editor recovers explicitly.                                                                                                                                                                                |
| D8  | A secure 12-hex marker, strict anchored parsing, uniqueness enforced by **v018, which is mandatory**. If v018 is not applied the dispatch path is unavailable (fail closed): nothing is claimed and nothing is sent. There is **no application-only uniqueness fallback**. Historical markers are preserved: every dispatched marker reaches an audit event before the row's marker is replaced. |
| D9  | `attempt_count INT NOT NULL DEFAULT 0`, incremented atomically **at the dispatch fence**, not when the claim is acquired. A claim that ends before the fence (setup incomplete, lease lost) is not an attempt.                                                                                                                                                                                   |
| D10 | Raise-new needs a reason of at least 15 characters, `acknowledgeDuplicateRisk === true`, at least 15 minutes as unknown, and a fresh server-side strict lookup with zero matches. The lookup throttle stays 5 minutes; both durations are constants and are raised if the D5 measurement shows longer indexing lag.                                                                              |
| D3  | `created:issue` trigger stays rejected. D4 and D5 stand as approved (D5 only after outgoing mail is re-verified disabled immediately beforehand).                                                                                                                                                                                                                                                |

Refinements made while implementing (each is stricter or equal, none relaxes a decision above):

1. **Schema readiness gate.** `deps.schema.dispatchReady()` is true only when v014 to v018 are all
   applied. While it is false `ensureAcceptanceRequested` returns the row untouched and logs
   `acceptance.dispatch_unavailable`. Any error reading readiness means "not ready".
2. **The lookup is not project-scoped.** The JQL is `summary ~ "\"KEPT-<marker>-C<cycle>\""`. The
   marker is unique and random, and the adoption predicate (reporter, creator, anchored summary,
   creation time, key not linked elsewhere) is what decides. Scoping to the desk project would only
   add a way for a moved request to be missed.
3. **Creation-time tolerance.** `created` must be at or after the row's creation minus two minutes
   (clock skew between Kept and Jira); the check is a floor, not a window.
4. **The sender does not look up its own request.** After an ambiguous result the next recompute,
   sweep or Editor re-evaluate takes the reconcile gate (5-minute throttle) and looks. An immediate
   lookup would almost always be blind (D5).
5. **Audit ids carry the attempt**: `acceptance-requested:{commitment}:{cycle}:{attempt}`, so a late
   result of attempt 1 can never overwrite the audit of attempt 2. Failures and unknowns use the same
   shape; a pre-dispatch failure uses the claim token in place of the attempt.
6. **Time as unknown** is read from the row's `updated_at`, which `recordUnknown` and
   `expireDispatched` set in the same statement as the state and nothing else changes while the row
   is unknown. It is equal to the audit time and is not subject to audit-table lag.
7. **Refusal retry needs a reason** (15 to 1,000 characters) like every other Editor state change.
8. **A request that carries the marker blocks raise-new** even when it fails the adoption predicate:
   a marker in the desk means a request may exist.

## Owner decisions (recorded 2026-12-19)

| #   | Decision                                   | How this ADR applies it                                                                                                                                                                                                                                                                                |
| --- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D1  | **Approved.** Claim and lease columns      | Additive columns through migrations v014 to v016. The `updated_at` fence is **rejected** (see Alternatives). Before any migration code is written or run, the exact schema, column definitions, indexes, rollback plan and compatibility facts are shown for separate approval: see "Proposed schema". |
| D2  | **Approved.** No automatic re-raise        | An ambiguous outcome is never re-sent by the system. Explicit Editor reconciliation: link an existing request, or authorise a new one with a reason and an acknowledgement of duplicate risk (rule 7, `resolveUnknownAcceptance`).                                                                     |
| D3  | **Rejected for now.** No new event trigger | `avi:jira:created:issue` is not added. Discovery stays pull-based. Reconciliation uses JQL lookups only. The manifest and its scopes do not change.                                                                                                                                                    |
| D4  | **Approved with restrictions.** Fault hook | A temporary, one-shot, development-only hook for one isolated QA commitment. Editor only, tightly scoped, impossible to activate in staging or production, removed before the clean final development deployment. It is **not part of the committed tree**: see "Temporary QA instrumentation".        |
| D5  | **Conditionally approved.** Index-lag test | About ten unique QA-only requests. Before the first one: verify outgoing mail is still disabled and the reporter is the controlled QA customer. Run through the actual Forge app identity. Keep every request: see "Temporary QA instrumentation".                                                     |
| D6  | **Approved.** 12 random hexadecimal marker | Each claim attempt draws 12 characters from a cryptographically secure source. Strict token-boundary parsing, uniqueness checks, never a substring match. The marker has to be stored for recovery to find it, which is a schema question: see D8.                                                     |

Questions that were open before the final approval (answered above; kept for the record).

| #   | Question                                                                                                                                                                                                                                                                           | Recommendation                                                                                                                                                                                                                                                                             |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D7  | Requirement 2 read strictly: once `REQUEST_DISPATCHED` is recorded, **no other worker may POST for that cycle**, whatever the outcome. The earlier draft re-sent automatically after a definitive refusal (400, 403, ...). That is now an Editor action (state `REQUEST_REFUSED`). | **Strict** (as written here). The cost is a manual "Retry request" after a refusal. The relaxation is an automatic retry after a cool-down, only for refusals proven "not created"; say so if you want it.                                                                                 |
| D8  | D6's random marker must be **persisted** so a later run can search for it. The three approved columns do not hold it.                                                                                                                                                              | A **fourth column** `request_marker CHAR(12) NULL` (v017) and a **unique index** on it (v018, optional, defence in depth). The alternative is to derive the marker from a hash of the claim token (no column, no index); it is weaker on inspection and uniqueness, see "Proposed schema". |
| D9  | `attempt_count` was drafted as `INT NOT NULL DEFAULT 0`. The migration contract test only allows nullable `ADD COLUMN ... NULL`, so that guard would have to be widened by exactly one allowed shape.                                                                              | Keep `NOT NULL DEFAULT 0` and widen the guard narrowly (avoids `NULL + 1` arithmetic bugs). The alternative is `INT NULL` read through `COALESCE(attempt_count, 0)` with no guard change.                                                                                                  |
| D10 | Guards on the Editor's "raise a new request": reason of at least 15 characters, `acknowledgeDuplicateRisk === true`, at least **15 minutes** since the row became unknown, and a **fresh server-side lookup that finds zero matches** at action time.                              | As written. The two durations (15 minutes, and the 5-minute lookup throttle) are constants and are tuned from the D5 measurement.                                                                                                                                                          |

## Non-negotiable requirements and where each is met

| #   | Requirement (owner, 2026-12-19)                                                          | Mechanism                                                                                                                                                                                                | Tests             |
| --- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| N1  | Only the owner of the valid atomic claim can dispatch                                    | Claim CAS gives one token; the fence CAS needs that token and a live lease; `DispatchTicket` makes the fence the only way to reach the gateway                                                           | C1 to C8, C11     |
| N2  | Once `REQUEST_DISPATCHED` is recorded, no other worker may issue another POST            | No statement moves a row from `REQUEST_DISPATCHED`, `REQUEST_OUTCOME_UNKNOWN` or `REQUEST_REFUSED` to `REQUESTING`. Only an Editor action leads back to `PENDING_REQUEST`. The 503 retry is removed (D7) | C7, R2 to R5, R11 |
| N3  | A crash or timeout after dispatch ends in safe reconciliation, never a blind retry       | Lease expiry reads as "result unknown", then JQL lookup and positive adoption only                                                                                                                       | R2 to R7          |
| N4  | JQL search is eventually consistent                                                      | Zero matches never leads to a create; lookups are throttled and repeated; the lag is measured (D5)                                                                                                       | R8, L1            |
| N5  | Exactly one strict verified match may be adopted; zero or several stay unknown or manual | Anchored final-token parse plus reporter, creator, cycle and uniqueness checks; two or more matches stay unknown with the keys shown to an Editor                                                        | R9, R10           |
| N6  | Existing J2 `AWAITING_REDELIVERY` holds are never bypassed                               | Invariant I4 below: no `UPDATE acceptance` predicate names that state except the ADR 0022 release; a guard test enforces it                                                                              | C9, C14           |
| N7  | Audit history and authorisation are preserved                                            | Audit before every state change that has customer meaning, deterministic ids; Editor only, `GLOBAL_PAGE` only for the new function; closed-by-default module list                                        | R13 to R15        |
| N8  | Concurrent Editor recomputes and sweep races are tested                                  | Concurrency plan C1 to C8 on the real SQL (SQLite harness) and on an in-memory repository, plus a seeded interleaving search                                                                             | C1 to C8          |
| N9  | Crash before dispatch, after dispatch, and after external success are tested             | R1 (before), R2 and R3 (after dispatch), R4 and R5 (after external success, before persistence); live with the D4 hook at four points                                                                    | R1 to R5, L3      |
| N10 | No claim of exactly-once; state the precise guarantees                                   | See "Guarantees and non-guarantees"                                                                                                                                                                      | review            |

## Guarantees and non-guarantees

**What this design guarantees**

- **G1. At-most-once automatic dispatch per claim.** One conditional `UPDATE` gives one caller a
  token, a second one (the fence) lets only that caller send. A caller that loses either update does
  not call JSM.
- **G2. No automatic second POST for a cycle once dispatch is recorded.** After the fence succeeds, no
  worker, queue redelivery, sweep, reaper or reconcile run sends another create, whatever happens
  next (success, refusal, ambiguity, crash). The only ways back to a new create are an **Editor**
  action on `REQUEST_OUTCOME_UNKNOWN` (reason, duplicate-risk acknowledgement) or on
  `REQUEST_REFUSED`. The one same-owner exception is the existing bounded wait-and-resend after
  **HTTP 429** (a request rejected before processing), inside the owner's own call.
- **G3. Positive adoption only.** An existing request is linked automatically only when exactly one
  issue passes the whole strict predicate. Absence, errors and ambiguity never link and never create.
- **G4. Visible, audited resolution.** Every unresolved outcome is a named state with an Editor
  action, and every Editor decision writes an audit event with the actor and reason.
- **G5. No bypass of the gap hold.** `AWAITING_REDELIVERY` is touched only by the ADR 0022 release.

**What it does not guarantee**

- **Not exactly-once.** Between "JSM created the request" and "Kept stored its key" Kept cannot
  know. JSM has no idempotency key and its search is an index. The design makes that window safe
  (no automatic duplicate, positive adoption, explicit Editor choice); it does not remove it.
- **A duplicate can still exist** if an Editor authorises a new request while the original was
  merely slow to appear, or if a create held inside the platform completes after an Editor action.
  The acknowledgement, the 15-minute wait and the fresh lookup reduce that; the audit trail and
  the superseded marker make it findable and closable by a person.
- **No promise about search latency.** JQL freshness is unmeasured until L1; the constants are
  tunable and the design does not depend on a particular value.
- **The marker is an identifier, not a credential.** The customer can read it. No decision relies on
  it alone.

## Context: what J3 is

A delivered commitment gets one JSM request per delivery cycle. `ensureAcceptanceRequested`
([acceptance-request.ts:22-39](../../src/application/acceptance-request.ts)) inserts the cycle's
row with `INSERT IGNORE` and returns the existing row to **every** caller. A row in
`PENDING_REQUEST` or `REQUEST_FAILED` is therefore handed to all workers that arrive before the
first one stores its result, and each of them calls JSM
([acceptance-request.ts:42](../../src/application/acceptance-request.ts)). The final
compare-and-set ([acceptance-request.ts:59](../../src/application/acceptance-request.ts)) lets
one result win; the others have already created a request. Reproduced in a throwaway test during
ADR 0022 (four concurrent first events, three JSM calls). It was not seen live.

Who can run the same commitment at the same time:

- the queue consumer (`recompute-run`, 300 s), serialised per commitment only by a best-effort
  concurrency key ([forge-queue.ts:24](../../src/infrastructure/forge-queue.ts));
- the Editor's re-evaluate, which recomputes **inline in the resolver**
  ([reevaluate.ts:105](../../src/application/reevaluate.ts)) and never goes through the queue;
- the daily sweep ([sweep.ts:91](../../src/application/sweep.ts)), also inline;
- a platform redelivery of a message whose first run timed out.

### Four more defects found while inspecting (all in scope of this ADR)

1. **A crash after JSM creates the request is not recovered.** The documented intent is "reuse the
   existing request" ([jsm-acceptance.ts:20-25](../../src/infrastructure/jsm/jsm-acceptance.ts)), but
   see the evidence below: the lookup it relies on probably cannot see the request.
2. **`POST /request` is retried on 503.** `withRetry`
   ([jira-gateway.ts:76-88](../../src/infrastructure/jira/jira-gateway.ts)) retries 429 and 503 for
   every call, including the create at
   [jsm-acceptance.ts:75](../../src/infrastructure/jsm/jsm-acceptance.ts). A 503 on a POST is
   ambiguous: the request may exist. A retry can create a second one.
3. **The marker match is a substring of the JSON.**
   [jsm-acceptance.ts:63](../../src/infrastructure/jsm/jsm-acceptance.ts) uses
   `JSON.stringify(existing).includes(marker)`. `KEPT-ABCD1234-C1` is a substring of
   `KEPT-ABCD1234-C10`, and of any field that mentions it.
4. **Delivery can be revoked while a request is being raised.** The revoke branch
   ([recompute.ts:240-274](../../src/application/recompute.ts)) only protects rows that are not
   `PENDING_REQUEST` or `REQUEST_FAILED`. A new in-flight state must be protected too.

## Investigation: what JSM can and cannot do

| Question                                                          | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                     | Confidence                                                               |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Does `POST /rest/servicedeskapi/request` take an idempotency key? | **No.** Zero mentions of idempotency in the Cloud reference (read 2026-12-19) and in the 3.8.4 reference. The body has no client-chosen id; JSM allocates the key.                                                                                                                                                                                                                                                                          | High (documentation)                                                     |
| What does `GET /request?searchTerm=` match?                       | The **summary**, with Jira text-search syntax and wildcards (3.8.4 reference). The Cloud page lists the parameter without a description.                                                                                                                                                                                                                                                                                                    | Medium                                                                   |
| What does `requestOwnership=ALL_REQUESTS` return?                 | Requests where the executing user is **creator or participant**, not every request in the desk. Live probe below shows it is reporter-based.                                                                                                                                                                                                                                                                                                | High                                                                     |
| Can the current lookup see Kept's requests?                       | **Very probably not.** Every request Kept raised has `creator = Kept (app)` and `reporter = the customer`. Run as the QA administrator (an agent), the same endpoint returned **0 of 10** requests with `ALL_REQUESTS`, with `OWNED_REQUESTS`, and with `searchTerm` (marker or a plain word), although the administrator is the Jira creator of KEPTJSMQA-6. The app's identity was **not** tested. The "found" branch has never run live. | High for an agent; **unverified for the app** (needs the app identity)   |
| Does JQL find a marker?                                           | **Yes.** `summary ~ "KEPT-BA61025B-C2"` (plain or quoted) returned exactly KEPTJSMQA-8; `…-C1` returned exactly KEPTJSMQA-7; another commitment's marker returned exactly KEPTJSMQA-9; the hex alone or the marker without `KEPT-` returned nothing; `text ~` also worked. The marker is matched as one whole token, so `-C1` does not match `-C2`.                                                                                         | High for the admin identity; **app visibility and index lag unmeasured** |
| Is search read-after-write consistent?                            | **Unknown.** The probes ran minutes after creation. Jira search is an index; a negative result right after a create is not proof of absence.                                                                                                                                                                                                                                                                                                | Unknown (experiment L1, D5)                                              |
| Can the app be told when a request appears?                       | Forge delivers `avi:jira:created:issue`, and flags events the app itself caused (`selfGenerated`). Delivery is not guaranteed: ECO-860 (events silently discarded and never retried, marked fixed 2026-11-23) and ECO-1848 (delayed delivery at peak). **Not adopted (D3).**                                                                                                                                                                | High (docs); not tested                                                  |
| How long can an owner run?                                        | Resolver and ordinary functions 25 s; async consumers 55 s by default, up to 900 s. Kept's consumer is 300 s ([manifest.yml:120](../../manifest.yml)).                                                                                                                                                                                                                                                                                      | High                                                                     |

Raw probe: `kept-qa/z20-lookup-probe.mjs` (read-only; nothing was created or
changed). Results are in QA report Section AA (not in Git).

**Conclusion.** With today's APIs **exactly-once cannot be guaranteed** across the window between
"JSM created the request" and "Kept stored its key". What can be guaranteed, and is the whole
design: G1 to G5 above.

## Decision

1. **Claim before calling JSM.** One conditional `UPDATE` moves `PENDING_REQUEST` (or a
   pre-dispatch `REQUEST_FAILED`) to `REQUESTING`, with a fresh claim token and a fresh random
   marker. Exactly one caller changes a row.
2. **Preflight, then fence.** The owner checks that JSM settings are complete (no HTTP). Then a second
   conditional `UPDATE` moves `REQUESTING` to `REQUEST_DISPATCHED`, only for the token holder whose
   lease is still valid. The create is sent only after that update succeeds. A stale or superseded
   owner cannot pass it.
3. **Only the fence holder can call JSM.** The gateway takes a `DispatchTicket` that only the
   repository can mint (see Security).
4. **Classify the result by an allow-list.** HTTP 400, 401, 403, 404, 422 and 429 mean "refused,
   not created". A key in a 200 or 201 means "created". **Everything else means "unknown"**
   (including 409, 5xx, timeouts, network errors, unreadable bodies).
5. **After dispatch, nothing is sent again automatically (G2, D7).** An expired `REQUESTING`
   (nothing was sent) returns to `PENDING_REQUEST`. An expired or ambiguous `REQUEST_DISPATCHED`
   goes to **lookup**. A refusal goes to `REQUEST_REFUSED`, which an Editor retries.
6. **Lookup uses JQL on the marker**, not the JSM `searchTerm` call, and adopts only if exactly one
   issue passes the strict predicate below. Zero matches is not evidence of absence (N4).
7. **No automatic re-raise after unknown (D2).** `REQUEST_OUTCOME_UNKNOWN` is resolved by lookup, or
   by an Editor choosing "link the request" or "raise a new request" under the guards of D10.
8. **Protect the states.** Delivery is never revoked while a request may exist.

### Invariants

- **I1.** Only the holder of the row's current token passes the fence.
- **I2.** A create is issued only by the process that passed the fence, and only after it did.
- **I3.** No statement moves a row into `REQUESTING` from `REQUEST_DISPATCHED`,
  `REQUEST_OUTCOME_UNKNOWN` or `REQUEST_REFUSED`.
- **I4.** No `UPDATE acceptance` predicate names `AWAITING_REDELIVERY`, except the ADR 0022 release.
- **I5.** Zero lookup matches, a lookup error or a permission error never leads to a create.

### State model

```
                           J2 release (CAS, ADR 0022)
  AWAITING_REDELIVERY ───────────────────────────────────┐
                                                         ▼
  (row created) ─────────────────────────────▶ PENDING_REQUEST ◀──────────────────────────┐
                                                    │      ▲                              │
                    claim: CAS, token T, marker M   │      │ lease expired,               │
                                                    ▼      │ nothing was sent             │
                                               REQUESTING ─┘                              │
                                                 │     │                                  │
              preflight: settings incomplete     │     │ fence CAS: needs T, lease valid  │
              (no JSM call)                      ▼     ▼                                  │
                                    REQUEST_FAILED     REQUEST_DISPATCHED ◀── only now may the create be sent
                                    (retried on the      │         │       │
                                     next recompute)     │         │       └─ 409, 5xx, timeout, network error,
                                                         │         │          unreadable 2xx, lease expired
                                       key in 200/201    │         │ 400 401 403 404 422 429          │
                                                         ▼         ▼                                  ▼
                                                    REQUESTED   REQUEST_REFUSED        REQUEST_OUTCOME_UNKNOWN
                                                                   │                          │       │
                                                                   │ Editor: retry            │       │ lookup: exactly one
                                                                   └──────────────────────────┼───────┼──▶ valid match ──▶ REQUESTED
                                                                                              │       │ Editor: LINK (verified) ──▶ REQUESTED
                                                    PENDING_REQUEST ◀─────────────────────────┘
                                                    Editor: RAISE_NEW (reason, acknowledgement, guards)
```

`REQUESTED`, `CONFIRMED`, `GAP_REPORTED` and `AWAITING_REDELIVERY` keep their meaning. Three new
states; the 32-character column already holds them (`REQUEST_OUTCOME_UNKNOWN` is 23,
`REQUEST_DISPATCHED` is 18, `REQUEST_REFUSED` is 15, `REQUESTING` is 10).

`REQUEST_FAILED` now means one thing: **no create was ever sent for that attempt** (settings were
incomplete before the fence). A post-dispatch refusal is `REQUEST_REFUSED`.

| From                      | To                        | Trigger                                   | Guard                                                     | Who             |
| ------------------------- | ------------------------- | ----------------------------------------- | --------------------------------------------------------- | --------------- |
| (none)                    | `PENDING_REQUEST`         | first recompute of a delivered cycle      | `INSERT IGNORE` on `(commitment, cycle)`                  | system          |
| `PENDING_REQUEST`         | `REQUESTING`              | claim                                     | row in that state; one winner                             | system          |
| `REQUEST_FAILED`          | `REQUESTING`              | claim on the next recompute after the fix | never dispatched (see Migration, legacy rows)             | system          |
| `REQUESTING`              | `REQUEST_FAILED`          | preflight: settings incomplete            | own token; no JSM call was made                           | system          |
| `REQUESTING`              | `REQUEST_DISPATCHED`      | fence                                     | own token, lease valid                                    | system          |
| `REQUESTING`              | `PENDING_REQUEST`         | lease expired                             | `claim_expires_at <= now`, token as read                  | system (reaper) |
| `REQUEST_DISPATCHED`      | `REQUESTED`               | create returned a key                     | own token                                                 | system          |
| `REQUEST_DISPATCHED`      | `REQUEST_REFUSED`         | refusal class                             | own token                                                 | system          |
| `REQUEST_DISPATCHED`      | `REQUEST_OUTCOME_UNKNOWN` | any other result, or lease expired        | own token, or `claim_expires_at <= now` and token as read | system          |
| `REQUEST_OUTCOME_UNKNOWN` | `REQUESTED`               | lookup finds exactly one valid request    | strict predicate (below)                                  | system          |
| `REQUEST_OUTCOME_UNKNOWN` | `REQUESTED`               | Editor links a request                    | same predicate, verified server-side                      | Editor          |
| `REQUEST_OUTCOME_UNKNOWN` | `PENDING_REQUEST`         | Editor raises a new request               | D10 guards                                                | Editor          |
| `REQUEST_REFUSED`         | `PENDING_REQUEST`         | Editor retries                            | audited                                                   | Editor          |
| `AWAITING_REDELIVERY`     | `PENDING_REQUEST`         | gap hold released (ADR 0022)              | unchanged                                                 | system / Editor |

No other transition exists (I3).

### Atomic operations (every statement is one `UPDATE`, Forge SQL has no transactions)

Each write changes the row (new token, new timestamps), so `affectedRows` is trustworthy on TiDB,
which counts changed rows. A caller that gets `affectedRows = 0` has not changed anything and does
not call JSM. **Any SQL error before the fence means no POST** (the POST needs a successful fence),
so a deploy-order or database fault can delay a request but not duplicate one.

```sql
-- 1. claim: one winner; draws the marker for this attempt (uniqueness checked first, see D6)
UPDATE acceptance
   SET state = 'REQUESTING', claim_token = ?T, claim_expires_at = ?now+90s,
       request_marker = ?M, attempt_count = attempt_count + 1, updated_at = ?now
 WHERE id = ? AND state IN ('PENDING_REQUEST', 'REQUEST_FAILED');

-- 2. fence: the only gate in front of the create
UPDATE acceptance
   SET state = 'REQUEST_DISPATCHED', claim_expires_at = ?now+330s, updated_at = ?now
 WHERE id = ? AND state = 'REQUESTING' AND claim_token = ?T AND claim_expires_at > ?now;

-- 3a. success (also accepts UNKNOWN so a slow, legitimate owner can still record its result)
UPDATE acceptance
   SET state = 'REQUESTED', jsm_request_key = ?, jsm_request_id = ?, customer_account_id = ?,
       claim_token = NULL, claim_expires_at = NULL, last_error_code = NULL, updated_at = ?now
 WHERE id = ? AND claim_token = ?T AND state IN ('REQUEST_DISPATCHED', 'REQUEST_OUTCOME_UNKNOWN');

-- 3b-i. preflight failed: no JSM call was made
UPDATE acceptance SET state = 'REQUEST_FAILED', last_error_code = ?, claim_token = NULL,
       claim_expires_at = NULL, updated_at = ?now
 WHERE id = ? AND claim_token = ?T AND state = 'REQUESTING';

-- 3b-ii. refused after dispatch (allow-listed class): not created, but never re-sent automatically
UPDATE acceptance SET state = 'REQUEST_REFUSED', last_error_code = ?, claim_token = NULL,
       claim_expires_at = NULL, updated_at = ?now
 WHERE id = ? AND claim_token = ?T AND state = 'REQUEST_DISPATCHED';

-- 3c. unknown, by the owner after an ambiguous result (claim_expires_at NULL: first lookup may run now)
UPDATE acceptance SET state = 'REQUEST_OUTCOME_UNKNOWN', last_error_code = ?, claim_expires_at = NULL,
       updated_at = ?now
 WHERE id = ? AND claim_token = ?T AND state = 'REQUEST_DISPATCHED';

-- 3d. unknown, by the reaper once the lease ran out (token as read, so a newer claim is never clobbered)
UPDATE acceptance SET state = 'REQUEST_OUTCOME_UNKNOWN', last_error_code = 'LEASE_EXPIRED',
       claim_expires_at = NULL, updated_at = ?now
 WHERE id = ? AND claim_token = ?Tread AND state = 'REQUEST_DISPATCHED' AND claim_expires_at <= ?now;

-- 4. reaper for a lease that expired before the fence (nothing was sent)
UPDATE acceptance SET state = 'PENDING_REQUEST', claim_token = NULL, claim_expires_at = NULL,
       updated_at = ?now
 WHERE id = ? AND state = 'REQUESTING' AND claim_token = ?Tread AND claim_expires_at <= ?now;

-- 5. Editor: raise a new request after unknown (the old marker stays in the audit event)
UPDATE acceptance SET state = 'PENDING_REQUEST', claim_token = NULL, claim_expires_at = NULL,
       last_error_code = NULL, updated_at = ?now
 WHERE id = ? AND state = 'REQUEST_OUTCOME_UNKNOWN';

-- 6. Editor: retry after a refusal (proven not created)
UPDATE acceptance SET state = 'PENDING_REQUEST', last_error_code = NULL, updated_at = ?now
 WHERE id = ? AND state = 'REQUEST_REFUSED';

-- 7. reconcile gate: the one worker that advances the throttle runs the lookup (one per 5 minutes)
UPDATE acceptance SET claim_expires_at = ?now+300s
 WHERE id = ? AND state = 'REQUEST_OUTCOME_UNKNOWN'
   AND (claim_expires_at IS NULL OR claim_expires_at <= ?now);
```

In `REQUEST_OUTCOME_UNKNOWN` the token is kept (so 3a still works for a slow legitimate owner) and
`claim_expires_at` is the reconcile throttle, not an owner lease. Adoption (lookup or Editor link)
reuses 3a with the token read from the row. Every predicate names the states it may change, and
`AWAITING_REDELIVERY` is in none of them (I4), so the gap hold cannot be claimed, reaped, reconciled
or bypassed.

### Concurrency: simultaneous recomputes

- The claim is the only way to reach the create. N concurrent callers produce one `affectedRows = 1`
  and N-1 zeros. A loser reads the row; if it is `REQUESTING` or `REQUEST_DISPATCHED` with a live
  lease it returns **OK** with that row (not an error, so the queue does not retry) and the
  recompute carries on. It never calls JSM.
- Losers do not wait or spin. If the owner dies, recovery comes from the reaper and the reconcile
  gate (below). To avoid a day's wait, a loser may enqueue one delayed recompute after the lease
  (`delayInSeconds` on the queue port, a small addition); otherwise the next Jira event, the daily
  sweep or the Editor's "re-evaluate" does it.
- The queue consumer, the Editor's re-evaluate (resolver, inline), the sweep and a queue redelivery
  all go through `ensureAcceptanceRequested`, so the per-commitment queue key stops being a
  correctness dependency.
- **Reaper against a live owner.** At the lease boundary the owner's fence (needs `claim_expires_at > now`)
  and the reaper (needs `claim_expires_at <= now`) have disjoint predicates, so at most one changes the
  row. If the reaper wins, the owner's fence changes nothing and it aborts before sending. If the fence
  wins, the reaper changes nothing.
- Delivery revoke is refused while the row is `REQUESTING`, `REQUEST_DISPATCHED`,
  `REQUEST_OUTCOME_UNKNOWN` or `REQUEST_REFUSED` (a request may exist or be about to). This extends
  the existing rule "an open customer request is never silently revoked".

### Lease and expiry

| State                     | Time  | Why                                                                                                                                                                                                                            |
| ------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `REQUESTING`              | 90 s  | Short is safe: the owner can only send after the fence CAS, and the CAS needs a still-valid lease. A stalled owner that loses its lease cannot send.                                                                           |
| `REQUEST_DISPATCHED`      | 330 s | Must exceed the longest function that can send. The consumer is 300 s ([manifest.yml:120](../../manifest.yml)); 30 s margin. After this time no owner is alive, so the state is read as "result unknown", not "still running". |
| `REQUEST_OUTCOME_UNKNOWN` | 5 min | Reconcile throttle (statement 7): at most one lookup per row per 5 minutes. Tuned from the D5 measurement.                                                                                                                     |

A contract test asserts `330 s > max(timeoutSeconds of every function that can reach the create)`,
so raising a timeout later fails CI instead of silently opening a duplicate window. Clocks: the
claim and the check run on Atlassian infrastructure; the margins are minutes, skew is milliseconds.
The existing leases (`notifications.ts`, `event-pipeline.ts`) use the same clock.

### Crash and recovery: the window a lease cannot fix

After the fence, the owner may die at any point:

| Point of death                                         | State left behind                 | What is true                               | Recovery                                                    |
| ------------------------------------------------------ | --------------------------------- | ------------------------------------------ | ----------------------------------------------------------- |
| After claim, before fence (**before dispatch**)        | `REQUESTING`                      | nothing was sent                           | reaper returns it to `PENDING_REQUEST`; safe to claim again |
| After fence, before the POST left (**after dispatch**) | `REQUEST_DISPATCHED`              | nothing exists, **but Kept cannot know**   | lookup finds nothing, then `UNKNOWN`; an Editor decides     |
| POST sent, JSM created it, owner died                  | `REQUEST_DISPATCHED`              | a request exists                           | lookup finds exactly one, adopted                           |
| POST created it, response lost or unparseable          | `REQUEST_DISPATCHED` or `UNKNOWN` | a request exists                           | same                                                        |
| Create returned a key, the SQL write failed or died    | `REQUEST_DISPATCHED`              | a request exists, key known only in memory | lookup adopts it (**external success before persistence**)  |

Reconcile runs for a `REQUEST_DISPATCHED` row whose lease expired (after 3d), and for
`REQUEST_OUTCOME_UNKNOWN` rows through the gate in statement 7. It is started by the next recompute
of that commitment, by the daily sweep (cap of 25 rows per run) and by an Editor's re-evaluate.

1. Query JQL: `project = <desk project> AND summary ~ "\"KEPT-<marker>-C<cycle>\""`, where the marker
   is the row's own `request_marker` (12 uppercase hex characters, validated) and the cycle an integer.
   Request the fields `summary`, `reporter`, `creator`, `created`. Nothing else reaches the query text.
2. **Adopt only if exactly one issue passes the whole predicate**:
   - the summary ends with ` [KEPT-<marker>-C<cycle>]`, parsed by the anchored expression
     `^(.*) \[KEPT-([0-9A-F]{12})-C([0-9]{1,6})\]$` and compared **for equality** with the row's marker
     and cycle (not a substring, and a marker-like text inside the title is ignored);
   - `reporter` equals the mapped portal contact;
   - `creator.accountType = app` (Kept raised it);
   - `created` is not earlier than the row's `created_at`;
   - the key is not already stored on another acceptance row (the unique index enforces it too).
     There is no time-window check on the claim: the marker is unique per attempt, so one is redundant.
3. Exactly one match: write `ACCEPTANCE_REQUESTED` (method `ADOPTED_BY_LOOKUP`), then 3a.
4. Zero matches, a lookup error or a permission error: **stay** (I5). Zero matches is not proof of
   absence (index lag, or the app cannot see the project).
5. Two or more matches: stay `UNKNOWN`, audit `ACCEPTANCE_OUTCOME_UNKNOWN` with
   `reason = MULTIPLE_MATCHES` and the keys. A human closes the extra request, then an Editor links
   the right one.

### Editor reconciliation: `resolveUnknownAcceptance`

One new function, **`resolveUnknownAcceptance`** (`id`, `action`, plus the fields below).
Editor only, `GLOBAL_PAGE` only. Validators take `unknown` and return a `Result`.

- **`LINK`** (`requestKey`, `reason`): the server reads the request and applies the same predicate
  against the row's current marker **or any marker recorded for this cycle in an earlier audit event**
  (a superseded attempt that appeared late). Then 3a. A request that fails the predicate is refused.
- **`RAISE_NEW`** (`reason`, `acknowledgeDuplicateRisk`): allowed only if **all** hold (D10):
  1. reason of 15 to 1,000 characters;
  2. `acknowledgeDuplicateRisk === true` (the boolean, not a truthy value);
  3. the row has been `REQUEST_OUTCOME_UNKNOWN` for at least 15 minutes (read from the
     `ACCEPTANCE_OUTCOME_UNKNOWN` audit event);
  4. a **fresh lookup, run by the server at that moment, finds zero matches**; one or more matches, or a
     lookup error, refuses it and points the Editor to `LINK`;
  5. the last result was not `MULTIPLE_MATCHES`.
     Then `ACCEPTANCE_RECONCILED` (action `RAISE_NEW`, actor, reason, acknowledgement, **superseded
     marker**) is written first, then statement 5. The next claim draws a new marker. The dialog shows the
     superseded marker so the Editor can search the desk for it before confirming.
- **Retry after refusal** (`resolveRefusedAcceptance`, or the same function with `action: 'RETRY'`; the
  name is settled at implementation): Editor only, audited (`ACCEPTANCE_RECONCILED`, action `RETRY`,
  refusal code), statement 6. No duplicate acknowledgement is needed because a refusal class is a
  proof of "not created".

A result that cannot be recorded because the row moved on (for example a slow owner returning after an
Editor raised a new request) is audited as `ACCEPTANCE_RECONCILED` with action `LATE_RESULT` and the
request key, so a person can close the extra request. It is never linked.

### Failure and retry matrix

| Situation                                               | Reached from               | Next state                                          | Sent again automatically?                | Why                                                                                 |
| ------------------------------------------------------- | -------------------------- | --------------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------- |
| JSM setup incomplete (`NOT_CONFIGURED_*`) at preflight  | `REQUESTING`               | `REQUEST_FAILED`                                    | yes, on the next recompute after the fix | no JSM call was made, nothing was dispatched                                        |
| Settings changed between preflight and send             | `REQUEST_DISPATCHED`       | `REQUEST_REFUSED`                                   | **no**; Editor retries                   | no HTTP was sent, but dispatch is recorded (N2)                                     |
| Another worker holds a live lease                       | (claim lost)               | unchanged                                           | no, the owner finishes                   | exactly the J3 case                                                                 |
| Own lease lost before the fence                         | `REQUESTING`               | unchanged (not ours)                                | no, abort before sending                 | a newer owner exists                                                                |
| 400, 401, 403, 404, 422                                 | `REQUEST_DISPATCHED`       | `REQUEST_REFUSED`                                   | **no**; Editor retries (D7)              | refused before creation: not created, still not re-sent                             |
| 429                                                     | `REQUEST_DISPATCHED`       | after the bounded in-owner waits, `REQUEST_REFUSED` | the **owner only**, within the same call | rejected by the rate limiter before processing                                      |
| 201 or 200 with a key                                   | `REQUEST_DISPATCHED`       | `REQUESTED`                                         | n/a                                      | audit first, then the CAS                                                           |
| 201 or 200 with no readable key                         | `REQUEST_DISPATCHED`       | `REQUEST_OUTCOME_UNKNOWN`                           | **no**, lookup only                      | a request exists                                                                    |
| 409, 500, 502, 503, 504, 408, network error, timeout    | `REQUEST_DISPATCHED`       | `REQUEST_OUTCOME_UNKNOWN`                           | **no**, lookup only                      | ambiguous (today's 503 retry is removed; anything not on the allow-list is unknown) |
| Function crash or timeout after the fence               | `REQUEST_DISPATCHED`       | `UNKNOWN` after the lease                           | **no**, lookup only                      | see the crash table                                                                 |
| Function crash or timeout before the fence              | `REQUESTING`               | `PENDING_REQUEST`                                   | yes, reaper then claim                   | nothing was sent                                                                    |
| Result CAS finds the state moved by the reaper          | `UNKNOWN`                  | `REQUESTED` by token (3a)                           | n/a                                      | a slow, legitimate owner still records its result                                   |
| Result CAS finds the row moved by an Editor action      | `PENDING_REQUEST` or later | unchanged                                           | n/a                                      | audited as `LATE_RESULT`, never linked                                              |
| SQL error while recording a created request             | `REQUEST_DISPATCHED`       | stays; lookup adopts                                | no                                       | the request exists                                                                  |
| SQL error before the fence (including a missing column) | `REQUESTING` or none       | unchanged                                           | no POST; retried by redelivery           | the fence did not succeed, so nothing was sent                                      |
| Lookup fails (JQL error, no access, rate limit)         | reconcile                  | unchanged                                           | no create; lookup again at the next gate | I5                                                                                  |
| Lookup finds nothing                                    | reconcile                  | `UNKNOWN`                                           | lookup again later; **no create**        | absence is not proven                                                               |
| Lookup finds two or more                                | reconcile                  | `UNKNOWN`, flagged                                  | no                                       | a human decides                                                                     |
| Editor `LINK` fails the predicate                       | `UNKNOWN`                  | unchanged                                           | no                                       | cannot grant decision rights to a stranger                                          |
| Editor `RAISE_NEW` passes every guard                   | `UNKNOWN`                  | `PENDING_REQUEST`                                   | then one normal claim and one create     | explicit, audited, acknowledged                                                     |
| Editor retry after refusal                              | `REQUEST_REFUSED`          | `PENDING_REQUEST`                                   | then one normal claim and one create     | explicit, audited                                                                   |

The inline retry of `createRequest` keeps **only 429**. A 503 is no longer retried by the create path,
because it may follow a committed create. The bounded number of 429 waits is the existing one in
`withRetry`.

### Idempotency and duplicate prevention (layers)

1. `UNIQUE(commitment_id, delivery_cycle)`: one row per cycle (exists).
2. **The claim and the fence**: at most one sender per state change.
3. The `DispatchTicket` capability: no code path can call JSM without a successful fence.
4. `UNIQUE(jsm_request_key)`: one request cannot be linked to two rows (exists).
5. A **random marker per attempt** (D6), drawn from a CSPRNG, checked for uniqueness before the claim
   (a read, redrawing up to three times), enforced by a unique index if D8 is approved, and matched only
   by the anchored final-token parse above.
6. Portal decision still requires reporter equal to `customer_account_id`, cycle equal to the
   commitment's, and state `REQUESTED` (unchanged).
7. Deterministic audit ids, so a retry of any step writes each event once.

**Marker (D6).** New requests use `KEPT-<12 uppercase hex>-C<cycle>` in the existing bracketed suffix
(`<title> [KEPT-…]`). The 12 characters come from an injected `randomHex` source (infrastructure uses
the platform CSPRNG, as `ids` uses `crypto.randomUUID`; the domain stays free of randomness). It is
**not derived from the commitment id**, so it cannot be predicted or reused across attempts. 48 bits
keeps collisions negligible at this scale, and the checks above cover the rest. Existing requests
(KEPTJSMQA-1 to -10) carry the old 8-hex form; they are linked by key, never by marker, and the new
parser does not accept the old form.

### Audit history

| Event                        | When                                                   | Deterministic id                            | Notes                                                                                                                                              |
| ---------------------------- | ------------------------------------------------------ | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ACCEPTANCE_REQUESTED`       | a request is known (created or adopted)                | `acceptance-requested:{commitment}:{cycle}` | existing; adds `method` (`CREATED`, `ADOPTED_BY_LOOKUP`, `LINKED_BY_EDITOR`), `attempt`, `marker`. Written **before** the CAS, as the other audits |
| `ACCEPTANCE_REQUEST_FAILED`  | preflight failure or refusal                           | `…:{commitment}:{cycle}:{attempt}`          | existing; adds `phase` (`PRE_DISPATCH`, `POST_DISPATCH`), code and HTTP class only                                                                 |
| `ACCEPTANCE_OUTCOME_UNKNOWN` | the row becomes unknown                                | `…:{commitment}:{cycle}:{attempt}`          | **new**; `reason` is one of the matrix rows, the `marker`, and the keys for `MULTIPLE_MATCHES`; no response text                                   |
| `ACCEPTANCE_RECONCILED`      | an Editor links, raises anew or retries; a late result | `…:{commitment}:{cycle}:{attempt}:{action}` | **new**; actor, reason, `acknowledgeDuplicateRisk`, request key for `LINK` and `LATE_RESULT`, superseded marker for `RAISE_NEW`                    |

Claims, fences and lease expiries before dispatch are logged (ids and counts only), not audited:
they carry no customer meaning, and the row's `attempt_count` and timestamps record them. Audit
types stay under the 40-character column. Reasons are stored in the audit event (as for
`GAP_HOLD_RELEASED`) and are never logged.

### Interaction with J2 and new cycles

- A held cycle (`AWAITING_REDELIVERY`) is excluded from the claim, the reaper, the reconcile gate and
  every Editor statement (I4). The ADR 0022 release CAS (`AWAITING_REDELIVERY` to
  `PENDING_REQUEST`) and the claim act on different states, so a release can never be skipped and a
  claim can never act on a hold.
- `readGapHold` already returns no hold once the current row is anything but the held state, so
  `REQUESTING`, `REQUEST_DISPATCHED`, `REQUEST_OUTCOME_UNKNOWN` and `REQUEST_REFUSED` are correctly
  "not held".
- A new cycle after a gap creates a new row with its own claim, token and marker. The cycle-1 row and
  its request are never touched. A cycle-1 row stuck in `UNKNOWN` or `REFUSED` cannot start cycle 2
  (no customer can report a gap on a request that does not exist); delivery is not revoked while it is
  unresolved.
- Waiving or renegotiating while a row is in flight is allowed. The owner still records its result;
  the portal then shows "no longer current".

## Temporary QA instrumentation (D4 and D5)

Both exist only to test this design live on the **development** installation. Neither is committed,
neither ships to staging or production, and both are removed before the final clean deployment.

### D4: one-shot fault hook

- **Not a feature flag.** The code is a patch kept outside the repository
  (`kept-qa/`), applied to a working tree for one temporary build deployed with
  `-e development`. The committed tree never contains it. A tripwire test in the final tree fails if
  the hook's identifiers exist (`faultPoint`, `armQaFault`).
- **Where it plugs in.** An optional injected dependency (`deps.fault`) called at three points in
  `acceptance-request.ts`: `BEFORE_FENCE` (crash before dispatch), `AFTER_FENCE_BEFORE_SEND`
  (after dispatch, before the POST) and `AFTER_SEND_BEFORE_RECORD` (external success before
  persistence). A fourth, `AFTER_SEND_RECORD_FAILS`, throws a simulated SQL error to test N9's "owner stays
  alive" case. The hook module is the only file that imports Forge.
- **A crash is a hang, not a throw.** A thrown error runs `catch` blocks, which is not a crash. The hook
  waits past the function's `timeoutSeconds` so the platform kills the invocation (300 s for the
  queue consumer), which is the closest real equivalent: nothing after the hook runs. The queue may
  redeliver; the expected results cover both outcomes.
- **Arming.** One function on the existing resolver (no manifest change), `armQaFault`:
  Editor only, `GLOBAL_PAGE` only, and refused unless **all** of: `getAppContext().environmentType` is
  `DEVELOPMENT`; the target is one commitment whose title carries the QA guard (`KEPT QA … (test only)`);
  the point name is one of the four; an expiry of at most 30 minutes. It writes one arm record in the
  existing `settings` store.
- **One shot.** The hook clears the arm record with a compare-and-delete **before** it acts, so a
  redelivered run is not hung again, and an expired record is ignored.
- **Impossible elsewhere.** Three independent guards: the code is not in any other build; at runtime the
  hook and `armQaFault` return immediately unless `environmentType === 'DEVELOPMENT'` (values confirmed
  in `@forge/bridge` `ExtensionEnvironment`; the runtime value in `@forge/api` is a string, so the check is
  an exact comparison); and the arm record is scoped to one commitment with an expiry. A unit test
  proves the hook is inert for `STAGING`, `PRODUCTION` and an unknown value.
- **Isolation.** A **new** QA commitment is created for it. C-105 to C-108, C-110 to C-113 and every
  existing QA request are never armed.
- **Removal.** After the live runs: discard the patch, rebuild from the committed tree, deploy to
  development, and check live that `armQaFault` no longer exists (the bridge returns an unknown-function
  error) and that the arm record is gone.

### D5: index-lag experiment (L1) and app-identity check (L0)

Preconditions, each checked and recorded in the QA report **immediately before the first probe**; if
any cannot be verified, the experiment does not start:

1. Jira outgoing mail is **disabled** (read-only check; not changed by the experiment).
2. The probes' reporter is the controlled QA customer (the mapped QA portal contact), verified from
   settings with the address masked.
3. Development installation of the QA site only.

Method:

- Run through the **actual Forge app identity**: a temporary, development-only, Editor-only diagnostic
  in the same temporary build creates the probes and runs the lookups as the app, not as a person.
- About ten requests, each with a unique marker of the form `KEPT-PROBE-<12 hex>` and a summary
  saying it is a lag test. `PROBE` is not hexadecimal, so no probe can ever satisfy the adoption
  predicate and none can be adopted by a commitment.
- For each probe, poll the same JQL form the reconciler uses, as the app, at increasing intervals
  (every 2 s for the first minute, then every 10 s up to 5 minutes, driven from the harness so each
  resolver call stays under 25 s). Record the time from the create response to the first poll that sees
  the issue, and whether it was ever missed.
- L0, in the same build: the app identity can (or cannot) see the QA project in JQL, and the old
  `searchTerm` lookup is (or is not) blind to app-raised requests.
- **Keep everything.** No request is deleted or modified. Keys, timings and the masked reporter go to a
  new QA report section (not in Git). The measured p95 and maximum set the throttle (5 min) and
  minimum-wait (15 min) constants; they never change whether a create may happen.
- Abort and report on any anomaly: an email is sent, a probe is visible to the customer portal in an
  unexpected way, or the reporter is not the QA customer.

## Security implications

- **New privileged actions** `resolveUnknownAcceptance` (and the refusal retry): Editor only,
  `GLOBAL_PAGE` only (the closed-by-default module list and `tests/security/module-isolation.test.ts`
  cover them), reasons 15 to 1,000 characters where required, audited with the actor.
- **`LINK` must not grant decision rights to a stranger.** The portal lets only the request's
  reporter decide (`loadOwned`,
  [acceptance-service.ts:37](../../src/application/acceptance-service.ts)), and
  `customer_account_id` is taken from the verified request. The predicate (marker, reporter equals
  the mapped contact, creator is the app, not linked elsewhere) is checked **on the server**, never
  from client input. The request key is validated by the existing `REQUEST_KEY_RE` first.
- **`RAISE_NEW` is the one deliberate duplicate-risk action.** The strict boolean acknowledgement, the
  reason, the 15-minute wait and the fresh lookup make it a conscious choice, and the audit event
  records who made it and which marker was superseded.
- **The claim token is a server secret in spirit**: never in an API response, a log, an audit event
  or a view; generated by the injected id source (the domain stays free of randomness); not
  guessable. It is not a credential, but it is the fence, so it is treated like one. The marker, by
  contrast, is customer-visible by design and is not a secret.
- **JQL injection**: only validated uppercase hex and integers reach the query text; a test feeds
  hostile commitment ids, markers and cycles.
- **No leak to customers or to the portal**: unknown, refused and in-flight states never reach a
  portal response (a request key exists only after `REQUESTED`); no owner or customer notification is
  sent (ADR 0015); Editors see the state on the detail page, ledger chip, Proof Pack and Promise
  Protection (HIGH action).
- **Logging**: ids, state names, HTTP class and counts only. Summaries and titles (customer text) are
  compared in memory and never logged. ARR and emails stay out of every new path. The fault hook logs
  only the point name and the commitment id.
- **Scopes and egress**: none added. JQL uses `read:jira-work`; the create and any request read use
  the existing `write` and `read:servicedesk-request`. No manifest trigger is added (D3).
- **Abuse and load**: one JSM call per claim; one lookup per row per 5 minutes; reconcile capped per
  sweep; losers never call JSM.
- **Residual risk (stated)**: a create still in transit inside the platform proxy could in theory
  complete after the 330 s lease. If an Editor then raises a new request, both exist; the
  `LATE_RESULT` audit and the superseded marker let a person find and close the extra one. Nothing is
  adopted blindly.

## Proposed schema (awaiting separate approval)

**Nothing below is written or applied.** This is the exact diff for review, as D1 requires.

### Schema diff

```
 acceptance
   id                   CHAR(36)      NOT NULL            PRIMARY KEY
   commitment_id        CHAR(36)      NOT NULL
   delivery_cycle       INT           NOT NULL
   jsm_request_key      VARCHAR(64)   NULL
   jsm_request_id       VARCHAR(32)   NULL
   customer_account_id  VARCHAR(128)  NULL
   state                VARCHAR(32)   NOT NULL            (new values fit: longest is 23)
   decided_by           VARCHAR(128)  NULL
   decided_at           DATETIME(3)   NULL
   note                 VARCHAR(1000) NULL
   last_error_code      VARCHAR(64)   NULL
   created_at           DATETIME(3)   NOT NULL
   updated_at           DATETIME(3)   NOT NULL
+  claim_token          CHAR(36)      NULL                (v014)
+  claim_expires_at     DATETIME(3)   NULL                (v015)
+  attempt_count        INT           NOT NULL DEFAULT 0  (v016)
+  request_marker       CHAR(12)      NULL                (v017, needs D8)
   UNIQUE uq_acceptance_cycle   (commitment_id, delivery_cycle)
   UNIQUE uq_acceptance_request (jsm_request_key)
+  UNIQUE uq_acceptance_marker  (request_marker)           (v018, optional, needs D8)
```

### Exact statements (append-only, one idempotent statement each)

```
v014_add_acceptance_claim_token       ALTER TABLE acceptance ADD COLUMN IF NOT EXISTS claim_token CHAR(36) NULL
v015_add_acceptance_claim_expires     ALTER TABLE acceptance ADD COLUMN IF NOT EXISTS claim_expires_at DATETIME(3) NULL
v016_add_acceptance_attempt_count     ALTER TABLE acceptance ADD COLUMN IF NOT EXISTS attempt_count INT NOT NULL DEFAULT 0
v017_add_acceptance_request_marker    ALTER TABLE acceptance ADD COLUMN IF NOT EXISTS request_marker CHAR(12) NULL
v018_unique_acceptance_request_marker CREATE UNIQUE INDEX IF NOT EXISTS uq_acceptance_marker ON acceptance (request_marker)
```

| Column             | Why this type                                                                                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claim_token`      | A UUID from the injected id source, lowercase `CHAR(36)` like every other id. `NULL` when nothing is claimed.                                                    |
| `claim_expires_at` | UTC instant, `DATETIME(3)` like every other instant. Owner lease while `REQUESTING` or `REQUEST_DISPATCHED`, reconcile throttle while `REQUEST_OUTCOME_UNKNOWN`. |
| `attempt_count`    | Number of claims. Gives audit ids and diagnostics a stable attempt number. `NOT NULL DEFAULT 0` (D9) so `attempt_count + 1` never meets `NULL`.                  |
| `request_marker`   | The 12 uppercase hex characters of the current attempt (D6). `CHAR(12)`, nullable so existing rows stay valid.                                                   |

### Indexes

- **No index** on `claim_token` or `claim_expires_at`. The table holds one row per commitment cycle; the
  reaper and sweep filter by `state` and read at most 25 rows per run, so a scan is cheap. Revisit
  only if the table grows beyond tens of thousands of rows.
- **`uq_acceptance_marker` (v018, optional).** It makes uniqueness a database fact rather than only an
  application check. Several `NULL`s are allowed in a unique index (the existing
  `uq_acceptance_request` on the nullable `jsm_request_key` already relies on this), so existing rows
  are unaffected. TiDB's grammar accepts `CREATE [UNIQUE] INDEX [IF NOT EXISTS]` (TiDB reference,
  checked 2026-12-19). **Not yet exercised in this repository, and not yet exercised through Forge's
  migration runner**: the repository has no index-only migration so far. The first development
  deployment is the test. If it fails, v018 is the last migration, so v014 to v017 are already applied,
  the app works without it (the application-level uniqueness check and the lookup predicate remain),
  and the statement is corrected before any staging or production ship. v018 is approved or declined
  separately from v014 to v017.

### Compatibility

- **Old code on the new schema (rollback, or a previous build still draining).** Additive, defaulted
  or nullable columns. The repositories use explicit column lists (`ACCEPTANCE_COLUMNS`, explicit
  `INSERT` and `UPDATE`), so an old build never reads or writes them, and an old `INSERT IGNORE` omits
  them and gets `NULL` and `0`. The one hazard is the **new states**: the old row reader
  (`rowToAcceptance`, `oneOf('state', ACCEPTANCE_STATES)`) throws on a state it does not know, which
  fails closed (see Rollback).
- **New code on the old schema (deploy order).** No code gates reads on migration completion.
  Migrations run from `avi:forge:installed:app` and `avi:forge:upgraded:app` through
  `migration-enqueue` and the `schema-migration-queue` consumer (up to 900 s), and are re-enqueued by
  the daily reconciliation, so there is a window after `forge deploy` in which new code can meet the old
  schema. Three rules close it:
  1. The new columns appear **only** in the claim-path statements (1 to 7). `ACCEPTANCE_COLUMNS` and
     every read model stay unchanged, so reading a commitment, a ledger or a portal page never depends
     on the migration.
  2. A claim-path statement that fails because a column is missing changes nothing, and the POST needs a
     successful fence, so **no request can be sent**. The error is retried by redelivery or the next
     recompute.
  3. Deploy only when no recompute is running or queued (check the inbox and the logs first), so an
     old-version invocation and a new-version invocation never overlap on one row during the cut-over.
- **Existing rows.** `claim_token` and `request_marker` are `NULL`, `claim_expires_at` is `NULL`,
  `attempt_count` is 0. `REQUESTED`, `CONFIRMED`, `GAP_REPORTED` and `AWAITING_REDELIVERY` rows keep
  their meaning and are untouched. Existing `PENDING_REQUEST` rows are claimed normally.
- **Legacy `REQUEST_FAILED` rows** (written before this ADR) may, in the worst case, record an ambiguous
  failure that the old code treated as "not created". Before deployment, a **read-only** count of
  acceptance rows by state on the development database must show **no** `REQUEST_FAILED` row (the QA
  rows are all `REQUESTED`, `CONFIRMED` or similar). If any exists, deployment stops and the owner is
  asked.

### Rollback plan

- **Schema:** none, on purpose. Migrations are append-only and never destructive (AGENTS.md), and the
  columns are harmless when unused. Dropping them would be its own approved migration (`vNNN_drop_...`).
  A migration abandoned before staging or production has never run there.
- **Code:** redeploy the previous build (2.13.0) to development. **Precondition**, checked with a
  read-only count while the new build is still live: no row in `REQUESTING`, `REQUEST_DISPATCHED`,
  `REQUEST_OUTCOME_UNKNOWN` or `REQUEST_REFUSED`. `REQUESTING` and `REQUEST_DISPATCHED` clear by
  themselves (the reaper turns them into `PENDING_REQUEST` or `UNKNOWN` within the lease), and an Editor
  resolves `UNKNOWN` and `REFUSED` with the new actions **before** the rollback, because the old build
  cannot read those states and would fail closed on that row.
- **Data:** `request_marker` values and `attempt_count` stay in the rows as history; the audit events
  carry the same information.

### Tests and harness that change with the schema (not yet written)

- `tests/unit/infrastructure/migrations.test.ts`: the "additive ADD COLUMN" guard gains exactly one
  allowed shape (`INT NOT NULL DEFAULT 0`, D9), the expected migration names are extended, and an index
  statement is asserted by its own check (it begins with `CREATE`, so the table-name filter must skip it).
  The guard is **not loosened** for any other shape.
- `tests/helpers/sqlite-executor.ts`: `migrationToSqlite` passes a `CREATE UNIQUE INDEX IF NOT EXISTS`
  statement through unchanged (SQLite supports it).
- A new `v014-v018-upgrade.test.ts` in the pattern of `v012-v013-upgrade.test.ts`: a database holding
  rows from the previous release is upgraded in place, old and new rows read correctly, and old-style
  `INSERT`s still work.

### The alternative for D8 (no fourth column)

Derive the marker as the first 12 hex characters of `SHA-256(claim_token)`. That needs no `request_marker`
column and no index, and the token is never exposed. Costs: uniqueness is only an application check,
the marker is lost when the token is cleared (so a superseded marker must be kept in audit events, as
here), the value cannot be inspected or queried in the table, and the marker is no longer "drawn
fresh from a CSPRNG" but a function of the token. Not recommended; offered so D8 is a real choice.

## Test plan

Fakes: an in-memory acceptance repository that applies the same predicates as the SQL, a gateway
whose create can be held on a deferred promise and made to "succeed then throw" or "time out but
create", a manual clock, an injected `randomHex`, and the SQLite harness for the real SQL.

### Concurrency (N1, N2, N6, N8)

| #   | Case                                                                                                                                                                                    | Expected                                                                                                |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| C1  | 8 parallel queue-consumer recomputes of a delivered, unrequested commitment                                                                                                             | exactly 1 JSM create, 1 claim winner, 1 `REQUESTED`, 1 `ACCEPTANCE_REQUESTED`                           |
| C2  | owner's create held open; the others run to completion                                                                                                                                  | no other create; they return OK; release the owner, then `REQUESTED`                                    |
| C3  | **5 concurrent Editor re-evaluates** (resolver path) of one fresh commitment                                                                                                            | 1 create                                                                                                |
| C4  | **daily sweep against an Editor re-evaluate**, both orders of arrival                                                                                                                   | 1 create                                                                                                |
| C5  | **daily sweep against a queue consumer**, both orders                                                                                                                                   | 1 create                                                                                                |
| C6  | queue consumers, Editor re-evaluates and the sweep, all at once and several of each                                                                                                     | 1 create                                                                                                |
| C7  | seeded interleaving search: 200 random schedules of 4 workers over claim, fence, send, record, reap and reconcile, with crashes injected                                                | in every schedule at most one POST per attempt, and no POST after dispatch without an Editor transition |
| C8  | **reaper against a live owner** at the lease boundary, both orders                                                                                                                      | one change wins; never a reset and a send                                                               |
| C9  | gap-hold release racing a claim of the same cycle                                                                                                                                       | release once; 1 request; the held row is never claimed or reaped                                        |
| C10 | revoke attempt while `REQUESTING`, `REQUEST_DISPATCHED`, `UNKNOWN`, `REFUSED`                                                                                                           | refused each time                                                                                       |
| C11 | stale owner (old token) tries the fence, the result, the failure and the unknown writes                                                                                                 | all four change nothing                                                                                 |
| C12 | two cycles of one commitment at once                                                                                                                                                    | independent rows, one request each                                                                      |
| C13 | SQL on the SQLite harness: every statement twice; the J3 baseline (4 concurrent first events)                                                                                           | the second run returns `affectedRows = 0`; was 3 creates, now 1                                         |
| C14 | **SQL state-predicate guard (N6, I4):** every repository mutation is run against a row in `AWAITING_REDELIVERY`; a static scan lists every `UPDATE acceptance` and its state predicates | each changes 0 rows; only the ADR 0022 release names the state                                          |

### Crash and recovery (N3, N4, N5, N9)

| #   | Case                                                                                                                                                                                                     | Expected                                                                                                                                         |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| R1  | **before dispatch:** die after claim, before fence; the lease passes                                                                                                                                     | reaper to `PENDING_REQUEST`; one later create; the dead owner cannot fence                                                                       |
| R2  | **after dispatch, before send:** die after the fence; lookup empty                                                                                                                                       | `UNKNOWN`; **no automatic create**; Editor `RAISE_NEW` (all guards) leads to exactly one create                                                  |
| R3  | **after dispatch:** the POST is sent and JSM creates the request, the owner dies before reading the response                                                                                             | lookup finds one; `REQUESTED`; **no second POST ever**                                                                                           |
| R4  | **external success, persistence fails:** the create returns a key, the result `UPDATE` fails with a SQL error, the owner stays alive                                                                     | stays `REQUEST_DISPATCHED`; lookup adopts; no second POST                                                                                        |
| R5  | **external success, process dies before persistence:** the create returns a key, the process dies                                                                                                        | same as R4                                                                                                                                       |
| R6  | a 504 or timeout where JSM did create                                                                                                                                                                    | `UNKNOWN`; lookup adopts after the lease                                                                                                         |
| R7  | 201 with an unreadable body                                                                                                                                                                              | `UNKNOWN`; lookup adopts                                                                                                                         |
| R8  | lookup empty for K runs, then finds the request (index lag)                                                                                                                                              | stays `UNKNOWN`, then adopts; zero creates in between; the throttle limits lookups to one per 5 minutes                                          |
| R9  | two matches                                                                                                                                                                                              | stays `UNKNOWN`; `MULTIPLE_MATCHES` audit with the keys; no adoption; `RAISE_NEW` refused                                                        |
| R10 | near-misses: marker as a substring, marker mid-title, `-C10` for `-C1`, wrong reporter, creator not the app, created before the row, key linked elsewhere, old 8-hex marker                              | none adopted                                                                                                                                     |
| R11 | allow-list: 400, 401, 403, 404, 422, 429 (bounded waits) lead to `REFUSED`; 409, 500, 502, 503, 504, 408, network error, an unlisted 4xx lead to `UNKNOWN`                                               | **no other worker, sweep or redelivery sends again**; the 503 is never resent; only the 429 owner re-sends                                       |
| R12 | slow legitimate owner returns after the reaper set `UNKNOWN`; and after an Editor `RAISE_NEW`                                                                                                            | first: records `REQUESTED` by token, no second request; second: `LATE_RESULT` audit, never linked                                                |
| R13 | audit-first: crash between the audit and the CAS                                                                                                                                                         | retry writes the audit once (deterministic id); the row converges                                                                                |
| R14 | Editor `LINK` with wrong reporter, other marker, bad key; `RAISE_NEW` with no reason, short reason, `acknowledgeDuplicateRisk` as `'true'`, `1`, missing, too early, lookup finds a match, lookup errors | all refused, row unchanged; a valid `RAISE_NEW` is followed by exactly one create                                                                |
| R15 | non-editors, the portal and the issue panel call the new functions                                                                                                                                       | FORBIDDEN (module isolation test)                                                                                                                |
| R16 | lease constants against manifest timeouts; hostile ids, markers and cycles in the JQL builder; a forced `randomHex` collision; a claim `UPDATE` that fails on a missing column                           | CI fails if `timeoutSeconds` grows past the lease; hostile input rejected before the query; collision redraws; **no POST** on the missing column |

### Live (development only; each item needs your approval first)

| #   | Check                                                                                                                                 | Needs                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| L0  | **App identity can run the JQL lookup and sees the QA project**, and the old `searchTerm` call really is blind to app-raised requests | the temporary diagnostic build                    |
| L1  | index lag: about 10 probe requests as the app, polled until visible (D5 protocol)                                                     | D5 preconditions, the temporary build             |
| L2  | concurrency: several re-evaluations and a queue event at one fresh delivered commitment; expect one request                           | the clean build deployed to development           |
| L3  | crash recovery with the D4 hook at `BEFORE_FENCE`, `AFTER_FENCE_BEFORE_SEND`, `AFTER_SEND_BEFORE_RECORD` (and the SQL-failure point)  | the temporary build and an isolated QA commitment |
| L4  | `UNKNOWN` and `REFUSED` resolution as an Editor, `LINK`, `RAISE_NEW` and retry                                                        | the clean build deployed to development           |
| L5  | after cleanup: `armQaFault` is gone, the arm record is gone, the clean build is live                                                  | the clean build                                   |

## Implementation outline (for planning only; none of it is started)

`ports.ts` (states, repository operations, `DispatchTicket`, the gateway outcome type, `randomHex`,
a lookup port); `acceptance-request.ts` (claim, preflight, fence, classify, reconcile);
`jsm-acceptance.ts` and the JSM and Jira gateways (no pre-create lookup, no 503 retry, the status
allow-list, the JQL lookup, the strict predicate, the new marker); `ledger-repositories.ts` and
`automation-activity.ts` (new states, the SQL above, columns in claim-path statements only);
`recompute.ts` (revoke guard, reconcile hook); `sweep.ts` (capped reconcile); `api.ts` and a new
`acceptance-reconcile.ts` (`resolveUnknownAcceptance` and the refusal retry); the audit codec;
presentation, Proof Pack and Promise Protection (labels and a HIGH action for Editors); the
frontend dialog; the tests above. The temporary D4 and D5 build is separate and never merged.
Roughly the size of ADR 0022, plus the schema work.

## Alternatives considered

| Option                                                           | Verdict                                                                                                              |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| A lease alone, retrying an expired `REQUESTING`                  | **Rejected.** It repeats the create after "JSM created it, Kept died", which is the failure to avoid.                |
| Fence on the row's `updated_at`, no migration (earlier Option 0) | **Rejected by the owner (D1).** Sound but harder to inspect, with no attempt counter.                                |
| Keep the JSM `searchTerm` pre-create lookup                      | **Rejected.** Reporter-scoped; very probably blind to requests raised on behalf of a customer; never exercised live. |
| Trust JQL "not found" as proof of absence, then re-create        | **Rejected.** Search is an index; absence is unproven. Only positive evidence is acted on.                           |
| Automatically re-raise after an unknown outcome                  | **Rejected by the owner (D2).** An Editor decides, with an acknowledgement.                                          |
| Automatically retry after a post-dispatch refusal                | **Not adopted (D7).** It would break the strict reading of requirement 2; available as a relaxation.                 |
| Event trigger (`avi:jira:created:issue`) as the recovery path    | **Rejected for now by the owner (D3).** A manifest change, and events can be dropped.                                |
| Rely on the queue's per-commitment concurrency key               | **Rejected.** Best effort, and the resolver and the sweep do not use it.                                             |
| Derive the marker from the commitment id (8 or 12 hex)           | **Superseded by D6.** Deterministic markers repeat across attempts; random per attempt does not.                     |
| Derive the marker from a hash of the claim token                 | **Offered under D8**, not recommended.                                                                               |
| A permanent debug flag for crash tests                           | **Rejected (D4).** The hook is a temporary patch, never in the committed tree.                                       |
| An external dedupe service                                       | **Rejected.** No egress (AGENTS.md).                                                                                 |
| Forge SQL transaction around the create                          | **Impossible.** One statement per call, no transactions.                                                             |

## Consequences

- Concurrent recomputes, resolver calls and sweeps create at most one request per claim; J3 is
  closed for the concurrent case.
- The crash-after-success case is **not** made exactly-once; it is made **safe**: no automatic
  second request, positive adoption when evidence exists, an explicit and audited Editor decision
  when it does not. The price is rare manual work and visible "request outcome unknown" and
  "request refused" states.
- Three acceptance states, two audit types (plus new fields on two existing ones), two Editor
  actions, four columns (three approved, one proposed) and one optional index are added; one inline
  retry (503) and one lookup (the JSM `searchTerm` call) are removed.
- Existing requests (KEPTJSMQA-1 to -10) and rows are untouched.

## Open questions

1. **D7 to D10** above (strict dispatch rule, marker storage, `attempt_count` definition, `RAISE_NEW`
   guards).
2. Does the app identity see the QA project in JQL? (L0; the design assumes yes, and falls back to the
   Editor path if not.)
3. How long does the index take on a busy site? (L1; it only tunes the throttle and the wait, never
   whether a create may happen.)
4. Is the legacy `REQUEST_FAILED` count on development really zero? (Read-only check before any
   deployment.)
