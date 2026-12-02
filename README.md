# EnterpriseX ERP (starter, ports 9100-9102)

## Run (Docker Desktop chahiye)
1. `docker compose up --build`
2. Web http://localhost:9100 | API http://localhost:9101/health | Reporting http://localhost:9102/docs
Ports: web 9100, api 9101, ai 9102, postgres 5467, redis 6403.
Admin: sign up with ADMIN_EMAIL (.env). Admin gives roles (Admin tab): procurement, warehouse, sales, finance, manager (+ approval limit).

## Capstone proof (purchase-to-pay failure safety)
`cd api && npm install && npm run test:capstone` (API running, ALLOW_FAULT=1). Python: `cd ai-service && pip install -r requirements.txt && pytest`.
Demo flow in UI: procurement creates vendor+product+PO -> manager approves -> warehouse receives -> finance posts invoice -> finance pays -> Finance tab shows balanced trial balance.

## Design decisions
- Every workflow step is ONE Postgres transaction (status + stock + journal). Injected failure (`x-fault` header) => full rollback; nothing half-done, so no compensation entries needed.
- Journal can never be unbalanced: DEFERRED constraint trigger checks debit=credit at COMMIT.
- Duplicate invoice: UNIQUE(vendor_id, invoice_number) + UNIQUE(po_id). Duplicate receipt/payment blocked by row lock + status check + UNIQUE(invoice_id).
- 3-way match: goods must be received AND invoice amount must equal PO value.
- Moving-average valuation stored as value per product; inventory account (1200) always equals stock valuation (tested).
- Segregation of duties: no self-approval; approval limits per manager; module access by role; closed periods reject postings.
- Fault injection is for tests only (ALLOW_FAULT=0 in production).

## Assessment status (honest)
| # | Assessment | Status |
|---|---|---|
| 01 | Frontend | Partial: role-aware modules (dashboard, procurement, inventory, sales, finance, admin). Vendor dashboard + component tests missing |
| 02 | Backend | Done (core): procurement, inventory, sales, invoicing, finance, approvals, reports |
| 03 | DB design | Done (core): COA, journals, POs, receipts, stock ledger, sales, invoices, periods. Add ER PNG from docs/architecture.md |
| 04 | Authorization | Partial: module roles, approval limits, audit log. Branch/department/warehouse scoping missing |
| 05 | Python finance | Done (core): journal validation, tax (Decimal), reconciliation, financial report; pytest passing |
| 06 | Reporting service | Partial: financial summary only (no inventory/procurement analytics) |
| 07 | Workflow engine | Done (core): atomic P2P + order-to-cash, rollback proven by tests |
| 08 | Integrations | Partial: CSV journal export only. Email, doc storage, vendor API mock missing |
| 09 | Docker | Partial: compose with healthcheck + volume. No workers; Redis unused |
| 10 | Git governance | YOU: push to GitHub, make feature branches + PRs, enable branch protection, set CODEOWNERS username |
| 11 | CI/CD | Partial: .github/workflows/ci.yml written (needs a real GitHub run). Staging/rollback missing |
| 12 | E2E tests | Partial: capstone script (30+ checks). Playwright + Jest missing |
| 13 | API docs | Partial: docs/openapi.yaml (key endpoints). Postman collection missing |
| 14 | Deployment | YOU: needs cloud VM, domain, HTTPS, backups (see steps given in chat) |
| 15 | Incident simulation | YOU + evaluator: reproduce, write RCA, add regression test (template: docs/ + capstone.js) |
