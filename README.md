# Kept — Customer Commitment Ledger for Jira

Every promise to a customer, tracked against the work that keeps it. A Forge-only app (no external
infrastructure) that records customer commitments, evaluates them against Jira delivery facts with a
deterministic forecast engine, and closes the loop with customer acceptance through JSM.

**Status:** Slice 2 implemented and verified offline. Domain, application layer, Forge SQL adapters
(tested on a SQLite harness), server-side authorization with ARR redaction, a persistent audit trail and a
first ledger UI exist. The app has **not** been deployed, the UI has never been rendered, and nothing has run
against a real Forge SQL database or Jira site. Jira linking, notifications and JSM acceptance are Slice 3+.
See [docs/IMPLEMENTATION_CHECKLIST.md](docs/IMPLEMENTATION_CHECKLIST.md) for exactly what is
PASS / BLOCKED / NOT STARTED.

```bash
npm install
npm run verify   # format:check + lint + typecheck + tests
```

Docs: [product spec](docs/PRODUCT_SPEC.md) · [architecture](docs/ARCHITECTURE.md) ·
[data model](docs/DATA_MODEL.md) · [forecast model](docs/FORECAST_MODEL.md) ·
[security](docs/SECURITY_AND_PRIVACY.md) · [threat model](docs/THREAT_MODEL.md) ·
[API / use cases](docs/API_USE_CASES.md) · [test plan](docs/TEST_PLAN.md) · [local development](docs/LOCAL_DEVELOPMENT.md) ·
[platform verification](docs/platform/ATLASSIAN_VERIFICATION.md) · [ADRs](docs/adr/).

The canonical specification is [KEPT_Development_Master_Prompt.md](KEPT_Development_Master_Prompt.md).
"Kept" is a provisional name pending Marketplace availability.
