# Kept — Customer Commitment Ledger for Jira

Every promise to a customer, tracked against the work that keeps it. A Forge-only app (no external
infrastructure) that records customer commitments, evaluates them against Jira delivery facts with a
deterministic forecast engine, and closes the loop with customer acceptance through JSM.

**Status:** Slice 0–1 foundation. The domain model, lifecycle, forecast engine, and Forge SQL migrations
are implemented and tested. There is no UI or Jira integration yet, and nothing has been deployed to a
Forge site. See [docs/IMPLEMENTATION_CHECKLIST.md](docs/IMPLEMENTATION_CHECKLIST.md) for exactly what is
PASS / BLOCKED / NOT STARTED.

```bash
npm install
npm run verify   # format:check + lint + typecheck + tests
```

Docs: [product spec](docs/PRODUCT_SPEC.md) · [architecture](docs/ARCHITECTURE.md) ·
[data model](docs/DATA_MODEL.md) · [forecast model](docs/FORECAST_MODEL.md) ·
[security](docs/SECURITY_AND_PRIVACY.md) · [threat model](docs/THREAT_MODEL.md) ·
[test plan](docs/TEST_PLAN.md) · [local development](docs/LOCAL_DEVELOPMENT.md) ·
[platform verification](docs/platform/ATLASSIAN_VERIFICATION.md) · [ADRs](docs/adr/).

The canonical specification is [KEPT_Development_Master_Prompt.md](KEPT_Development_Master_Prompt.md).
"Kept" is a provisional name pending Marketplace availability.
