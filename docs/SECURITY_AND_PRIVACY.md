# Security and privacy

Controls are requirements from the master prompt. "Status" says whether it exists **today**.

| Control                                                                                                               | Status                                                                          |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Authorization enforced in backend services, never only in UI                                                          | Planned — Slice 2 (no resolvers exist yet)                                      |
| Editor-group check server-side on every ARR / commercial read or write                                                | Planned — Slice 2                                                               |
| ARR omitted entirely (not masked) from responses for non-editors                                                      | Planned — Slice 2                                                               |
| Identity from Forge context only; never trust client account ids                                                      | Planned — Slice 2 / 6                                                           |
| `asUser` for reads that must honour Jira permissions; `asApp` only for app-owned writes after an explicit authz check | Planned — Slice 3                                                               |
| Minimal OAuth scopes; only for implemented modules                                                                    | In effect: manifest declares **no scopes** today                                |
| No egress / no external services                                                                                      | Enforced by manifest contract test                                              |
| Untrusted input validated at the boundary; domain validators accept `unknown` and cannot throw on bad data            | Built (domain)                                                                  |
| Append-only audit with actor, correlation id, before/after                                                            | Built (domain `createAuditEvent`, table); persistence in Slice 2                |
| No secrets in source; synthetic demo fixtures only                                                                    | In effect (`.gitignore` excludes `.env*`, keys)                                 |
| Logs never contain ARR, contract text, emails, notes or tokens; correlation ids                                       | Planned — logger in Slice 2 (currently only a non-sensitive migration log line) |
| Money as integer minor units; overflow is an error                                                                    | Built                                                                           |

## Data classification

Commercial data (ARR, consequence, source reference, notes) is _restricted_: editors only. Operational
data (title, due date, status, linked issues) follows Jira permissions. Customer-facing JSM views show a
whitelisted projection (ADR 0004). Evaluations store compact input snapshots (issue keys/dates, no free text).

## Dependency posture

`npm audit --omit=dev`: 2 moderate (transitive `glob`/`minimatch` via the Forge CLI tree, not bundled
into the app). Tracked; not silenced.
