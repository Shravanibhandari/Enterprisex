# EnterpriseX architecture
```mermaid
flowchart LR
  Web[Next.js :9100] --> API[Express API :9101]
  API --> DB[(PostgreSQL)]
  API --> AI[FastAPI reporting :9102]
  API -.future.-> Redis[(Redis)]
```
Ownership: Express + PostgreSQL own ALL business data (POs, stock, journals). FastAPI owns no data; it only computes reports/validation from numbers Express sends.

## ER (core)
```mermaid
erDiagram
  vendors ||--o{ purchase_orders : supplies
  purchase_orders ||--|{ po_lines : has
  purchase_orders ||--o| goods_receipts : received_by
  purchase_orders ||--o| vendor_invoices : billed_by
  vendor_invoices ||--o| payments : settled_by
  products ||--o{ po_lines : ordered
  products ||--o{ stock_ledger : moves
  journal_entries ||--|{ journal_lines : contains
  accounts ||--o{ journal_lines : posts_to
```
## Purchase-to-pay state machine
pending_approval -> approved -> received -> invoiced -> paid (or pending_approval -> rejected). Each arrow = ONE DB transaction (status + stock + journal commit together or not at all).
