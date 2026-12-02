# Technical upgrade
Business report: authenticated GET /api/v1/reports/business (finance/manager/admin), aggregates purchase value excluding rejected orders, sales revenue/cost, inventory valuation and low stock (<=5). FastAPI computes gross profit and margin; unavailable service returns 503. Values are lifetime totals, not period-specific.
Integrity report: GET /api/v1/reports/integrity checks unbalanced journal entries, stock ledger differences and missing receipts. Read-only diagnostics, not automatic repairs.
Incident drill: run capstone on a test database with ALLOW_FAULT=1. Inject after-stock and after-journal faults; transaction rollback must preserve stock and journal totals. Concurrent receipts must have one winner. Capture logs and test output. Disable ALLOW_FAULT in production.
Backup: scripts/backup.ps1 creates a custom-format archive and verifies its listing. Restore to a separate disposable database before claiming restore evidence. Never overwrite production data during a drill.
Database and Redis host ports removed; Docker service DNS remains available. Existing named volume retained.
Governance: configure main branch protection, require CI and reviewed pull requests; replace CODEOWNERS placeholders with actual repository owners. Tag a release only after checks pass.
Deployment: actual VM, HTTPS, secrets, monitoring and restore drill require operator access. No live deployment is claimed.
Remaining: organization/branch/department/warehouse authorization, integrations and durable worker, browser E2E, full API contracts, live deployment and CI evidence.
