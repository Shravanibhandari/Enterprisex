from decimal import Decimal, ROUND_HALF_UP
from typing import Literal
from fastapi import FastAPI
from pydantic import BaseModel, Field

app = FastAPI(title="EnterpriseX Finance Processing & Reporting")
q = lambda x: Decimal(x).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)   # explicit rounding rule

class JLine(BaseModel):
    account: str
    debit: Decimal = Field(default=Decimal("0"), ge=0)
    credit: Decimal = Field(default=Decimal("0"), ge=0)

class JournalIn(BaseModel):
    lines: list[JLine] = Field(min_length=2)

@app.get("/health")
def health():
    return {"ok": True}

@app.post("/journal/validate")
def validate(j: JournalIn):
    errs = []
    for i, l in enumerate(j.lines, 1):
        if l.debit > 0 and l.credit > 0: errs.append(f"line {i}: debit and credit both set")
        if l.debit == 0 and l.credit == 0: errs.append(f"line {i}: zero amount")
    d, c = sum(l.debit for l in j.lines), sum(l.credit for l in j.lines)
    if d != c: errs.append(f"unbalanced: debit {q(d)} vs credit {q(c)}")
    return {"balanced": d == c, "total_debit": str(q(d)), "total_credit": str(q(c)), "errors": errs, "valid": not errs}

class TaxIn(BaseModel):
    amount: Decimal = Field(ge=0)
    rate_pct: Decimal = Field(ge=0, le=100)
    inclusive: bool = False

@app.post("/tax/calculate")
def tax(t: TaxIn):
    if t.inclusive:
        net = q(t.amount / (1 + t.rate_pct / 100)); return {"net": str(net), "tax": str(q(t.amount) - net), "gross": str(q(t.amount))}
    tx = q(t.amount * t.rate_pct / 100); return {"net": str(q(t.amount)), "tax": str(tx), "gross": str(q(t.amount) + tx)}

class Acct(BaseModel):
    code: str
    name: str
    type: Literal["asset", "liability", "equity", "revenue", "expense"]
    debit: Decimal = Field(ge=0)
    credit: Decimal = Field(ge=0)

class FinIn(BaseModel):
    accounts: list[Acct]

@app.post("/reports/financials")
def financials(p: FinIn):
    t = {k: Decimal(0) for k in ("asset", "liability", "equity", "revenue", "expense")}
    for a in p.accounts:
        t[a.type] += (a.debit - a.credit) if a.type in ("asset", "expense") else (a.credit - a.debit)
    cogs = sum((a.debit - a.credit for a in p.accounts if a.code == "5000"), Decimal(0))
    net = t["revenue"] - t["expense"]
    return {"assets": str(q(t["asset"])), "liabilities": str(q(t["liability"])), "equity": str(q(t["equity"])),
            "revenue": str(q(t["revenue"])), "expenses": str(q(t["expense"])), "net_income": str(q(net)),
            "gross_margin_pct": str(q((t["revenue"] - cogs) * 100 / t["revenue"])) if t["revenue"] else None,
            "equation_holds": t["asset"] == t["liability"] + t["equity"] + net}

class Item(BaseModel):
    ref: str
    amount: Decimal

class ReconIn(BaseModel):
    ledger: list[Item]
    bank: list[Item]

@app.post("/reconcile")
def reconcile(r: ReconIn):
    bank = {(b.ref, b.amount) for b in r.bank}
    ledger = {(l.ref, l.amount) for l in r.ledger}
    return {"matched": len(bank & ledger), "unmatched_ledger": sorted(x[0] for x in ledger - bank), "unmatched_bank": sorted(x[0] for x in bank - ledger)}


class BusinessIn(BaseModel):
    purchase_count: int = Field(ge=0)
    purchase_value: Decimal = Field(ge=0)
    sales_count: int = Field(ge=0)
    revenue: Decimal = Field(ge=0)
    cost: Decimal = Field(ge=0)
    inventory_value: Decimal = Field(ge=0)
    low_stock: int = Field(ge=0)

@app.post('/reports/business')
def business_report(p: BusinessIn):
    return {**p.model_dump(mode='json'), 'gross_profit': str(q(p.revenue-p.cost)),
            'gross_margin_pct': str(q((p.revenue-p.cost)*100/p.revenue)) if p.revenue else None}
