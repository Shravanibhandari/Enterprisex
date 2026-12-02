from fastapi.testclient import TestClient
from main import app

c = TestClient(app)

def test_journal_balanced_and_unbalanced():
    ok = c.post("/journal/validate", json={"lines": [{"account": "1200", "debit": "100"}, {"account": "2100", "credit": "100"}]}).json()
    bad = c.post("/journal/validate", json={"lines": [{"account": "1200", "debit": "100"}, {"account": "2100", "credit": "99.99"}]}).json()
    assert ok["valid"] and not bad["valid"] and "unbalanced" in bad["errors"][0]

def test_journal_rejects_bad_input():
    assert c.post("/journal/validate", json={"lines": [{"account": "x", "debit": "-1"}, {"account": "y"}]}).status_code == 422

def test_tax_rounding_half_up():
    assert c.post("/tax/calculate", json={"amount": "10.05", "rate_pct": "10"}).json()["tax"] == "1.01"
    r = c.post("/tax/calculate", json={"amount": "110", "rate_pct": "10", "inclusive": True}).json()
    assert (r["net"], r["tax"]) == ("100.00", "10.00")

def test_tax_invalid_rate():
    assert c.post("/tax/calculate", json={"amount": "1", "rate_pct": "101"}).status_code == 422

def test_financials_equation():
    r = c.post("/reports/financials", json={"accounts": [
        {"code": "1200", "name": "Inv", "type": "asset", "debit": "650", "credit": "0"},
        {"code": "2000", "name": "AP", "type": "liability", "debit": "0", "credit": "50"},
        {"code": "4000", "name": "Rev", "type": "revenue", "debit": "0", "credit": "600"},
        {"code": "5000", "name": "COGS", "type": "expense", "debit": "400", "credit": "0"},
        {"code": "1000", "name": "Cash", "type": "asset", "debit": "600", "credit": "1000"}]}).json()
    assert r["net_income"] == "200.00" and r["gross_margin_pct"] == "33.33" and r["equation_holds"] is True

def test_reconcile():
    r = c.post("/reconcile", json={"ledger": [{"ref": "A", "amount": "5"}, {"ref": "B", "amount": "7"}], "bank": [{"ref": "A", "amount": "5"}, {"ref": "C", "amount": "9"}]}).json()
    assert r == {"matched": 1, "unmatched_ledger": ["B"], "unmatched_bank": ["C"]}
