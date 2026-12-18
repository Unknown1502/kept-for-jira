# ADR 0020 — Module-aware authorization: each API function answers one Forge module

Status: accepted (2026-12-18). Verification: local only (see below).

## Context

One resolver function (`kept-resolver`) serves three Custom UI modules: the global page (`jira:globalPage`), the
issue panel (`jira:issueContext`) and the Jira Service Management portal request view
(`jiraServiceManagement:portalRequestDetail`, `unlicensedAccess: customer`). Authorization was by role only. A
portal customer who also happened to be in the editor group could therefore call internal functions (ledger,
ARR, settings) from the portal page, and a future function would be reachable from every module unless someone
remembered to block it.

## Decisions

1. **The module comes from Forge, never from the payload.** The resolver maps `context.extension.type` to
   `GLOBAL_PAGE`, `ISSUE_PANEL` or `PORTAL` (`moduleFrom`) and passes it on the caller. Anything else, including
   a missing type, is `null`. A `module` field in the request payload is ignored.
2. **An allow-list per function, closed by default.** `getPortalAcceptance`, `confirmDelivery` and `reportGap`
   answer only `PORTAL`; `getIssueContext` and `simulateSlip` answer only `ISSUE_PANEL`; every other function,
   including any added later, answers only `GLOBAL_PAGE`.
3. **Checked before the handler runs.** `handleApiRequest` refuses a call from the wrong or an unknown module with
   `FORBIDDEN` ("This request is not available from here.") before any read or write, and logs
   `api.module_denied {fn, module}`. The resolver logs `resolver.unknown_module {fn, type}` with the type
   reduced to `[A-Za-z:]`, at most 64 characters. Role checks (editor, admin, portal reporter) still run inside
   each handler; module isolation is an extra layer, not a replacement.

## Consequences

- A portal customer can only read and answer their own acceptance request, whatever groups they are in.
- If Forge ever reports an unexpected `extension.type` for one of the three modules, every call from that module
  is refused (fail closed). The two log events make that visible in `forge logs` after deployment.
- No manifest, scope or schema change.

## Verification status

`tests/security/module-isolation.test.ts` passes locally (every function, every module, payload spoofing,
unknown modules, denial log fields). The live `extension.type` values have not yet been observed on the
development site after this change.
