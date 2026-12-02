import express from 'express'; import cors from 'cors'; import pg from 'pg';
import bcrypt from 'bcryptjs'; import jwt from 'jsonwebtoken'; import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const SECRET = process.env.JWT_SECRET, V = '/api/v1';
class Http extends Error { constructor(status, code) { super(code); this.status = status; this.code = code; } }
const app = express(); app.use(cors()); app.use(express.json());
app.use((req, res, next) => { req.id = crypto.randomUUID(); res.setHeader('x-request-id', req.id);
  console.log(JSON.stringify({ rid: req.id, method: req.method, path: req.url })); next(); });
const wrap = f => (q, s, n) => f(q, s, n).catch(n);
const auth = roles => (q, s, n) => { try {
  q.user = jwt.verify((q.headers.authorization || '').slice(7), SECRET);
  if (roles && !roles.includes(q.user.role) && q.user.role !== 'admin') return s.status(403).json({ error: 'forbidden' }); n();   // admin passes every module gate
} catch { s.status(401).json({ error: 'unauthorized' }); } };
const sign = u => jwt.sign({ id: u.id, role: u.role, email: u.email }, SECRET, { expiresIn: '2h' });
const rows = async (sql, p = [], c = pool) => (await c.query(sql, p)).rows;
const audit = (a, action, entity, id, detail, c = pool) => c.query('INSERT INTO audit_log(actor_id,action,entity,entity_id,detail) VALUES($1,$2,$3,$4,$5)', [a, action, entity, id, detail]);
// One DB transaction = one business transaction. Any throw => full ROLLBACK (stock + journals + status together).
const tx = async fn => { const c = await pool.connect(); try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); } };
const fault = (q, name) => { if (process.env.ALLOW_FAULT === '1' && q.headers['x-fault'] === name) throw new Error('injected fault: ' + name); };   // controlled failure for testing
async function post(c, refType, refId, memo, lines) {
  const p = (await rows("SELECT status FROM fin_periods WHERE period=to_char(now(),'YYYY-MM')", [], c))[0];
  if (p?.status === 'closed') throw new Http(409, 'period_closed');
  const e = (await rows('INSERT INTO journal_entries(ref_type,ref_id,memo) VALUES($1,$2,$3) RETURNING id', [refType, refId, memo], c))[0];
  for (const l of lines) await c.query('INSERT INTO journal_lines(entry_id,account_id,debit,credit) SELECT $1,id,$2,$3 FROM accounts WHERE code=$4', [e.id, l.debit || 0, l.credit || 0, l.code]);
}
const lockPO = async (c, id) => { const po = (await rows('SELECT *,total::text AS total_t FROM purchase_orders WHERE id=$1 FOR UPDATE', [id], c))[0]; if (!po) throw new Http(404, 'not_found'); return po; };
app.get('/health', wrap(async (_q, s) => { await pool.query('SELECT 1'); s.json({ ok: true }); }));

// ---- Auth + admin (module-level access + approval limits) ----
const limiter = rateLimit({ windowMs: 60000, limit: 60 });
app.post(`${V}/auth/register`, limiter, wrap(async (q, s) => {
  const { email, password } = q.body;
  if (!/^\S+@\S+\.\S+$/.test(email || '') || (password || '').length < 8) throw new Http(400, 'valid email and 8+ char password required');
  try { const u = (await rows('INSERT INTO users(email,password_hash,role) VALUES($1,$2,$3) RETURNING id,email,role', [email, await bcrypt.hash(password, 10), email === process.env.ADMIN_EMAIL ? 'admin' : 'staff']))[0];
    s.status(201).json({ token: sign(u), user: u }); } catch (e) { if (e.code === '23505') throw new Http(409, 'email_taken'); throw e; }
}));
app.post(`${V}/auth/login`, limiter, wrap(async (q, s) => {
  const u = (await rows('SELECT * FROM users WHERE email=$1', [q.body.email]))[0];
  if (!u || !(await bcrypt.compare(q.body.password || '', u.password_hash))) throw new Http(401, 'wrong_credentials');
  s.json({ token: sign(u), user: { id: u.id, email: u.email, role: u.role } });
}));
app.get(`${V}/users`, auth([]), wrap(async (_q, s) => s.json(await rows('SELECT id,email,role,approval_limit::text FROM users ORDER BY id'))));
app.patch(`${V}/users/:id`, auth([]), wrap(async (q, s) => {
  const { role, approvalLimit } = q.body;
  if (!['staff', 'procurement', 'warehouse', 'sales', 'finance', 'manager', 'admin'].includes(role) || !(+approvalLimit >= 0)) throw new Http(400, 'role and approvalLimit>=0 required');
  await pool.query('UPDATE users SET role=$1,approval_limit=$2 WHERE id=$3', [role, approvalLimit, q.params.id]); await audit(q.user.id, 'user_update', 'user', +q.params.id, `${role}/${approvalLimit}`); s.json({ ok: true });
}));
app.get(`${V}/audit`, auth([]), wrap(async (_q, s) => s.json(await rows('SELECT * FROM audit_log ORDER BY id DESC LIMIT 100'))));
app.get(`${V}/stock-ledger`, auth(['warehouse','finance','manager']), wrap(async (_q,s)=>s.json(await rows('SELECT l.*,p.name,p.sku FROM stock_ledger l JOIN products p ON p.id=l.product_id ORDER BY l.id DESC LIMIT 100'))));
app.get(`${V}/accounts`, auth(), wrap(async (_q, s) => s.json(await rows('SELECT * FROM accounts ORDER BY code'))));

// ---- Vendors + products ----
app.post(`${V}/vendors`, auth(['procurement']), wrap(async (q, s) => { if (!q.body.name?.trim()) throw new Http(400, 'name required');
  try { s.status(201).json((await rows('INSERT INTO vendors(name,email) VALUES($1,$2) RETURNING *', [q.body.name.trim(), q.body.email || null]))[0]); } catch (e) { if (e.code === '23505') throw new Http(409, 'vendor_exists'); throw e; } }));
app.get(`${V}/vendors`, auth(), wrap(async (_q, s) => s.json(await rows('SELECT * FROM vendors ORDER BY id'))));
app.post(`${V}/products`, auth(['procurement']), wrap(async (q, s) => { const { sku, name, price } = q.body;
  if (!sku?.trim() || !name?.trim() || !(+price >= 0)) throw new Http(400, 'sku, name, price>=0 required');
  try { s.status(201).json((await rows('INSERT INTO products(sku,name,price) VALUES($1,$2,$3) RETURNING id,sku,name', [sku.trim(), name.trim(), price]))[0]); } catch (e) { if (e.code === '23505') throw new Http(409, 'sku_exists'); throw e; } }));
app.get(`${V}/products`, auth(), wrap(async (_q, s) => s.json(await rows('SELECT id,sku,name,price::text,qty_on_hand,inventory_value::text FROM products ORDER BY id'))));

// ---- Purchase-to-pay: PO -> approval -> goods receipt -> 3-way invoice match -> payment ----
app.post(`${V}/purchase-orders`, auth(['procurement']), wrap(async (q, s) => {
  const { vendorId, lines } = q.body;
  if (!Number.isInteger(vendorId) || !Array.isArray(lines) || !lines.length || lines.length > 50 ||
    lines.some(l => !Number.isInteger(l.productId) || !Number.isInteger(l.qty) || l.qty < 1 || l.qty > 100000 || !(+l.unitPrice > 0 && +l.unitPrice <= 1e7))) throw new Http(400, 'vendorId and valid lines required');
  const po = await tx(async c => {
    const p = (await rows('INSERT INTO purchase_orders(vendor_id,created_by) VALUES($1,$2) RETURNING id', [vendorId, q.user.id], c))[0];
    for (const l of lines) await c.query('INSERT INTO po_lines(po_id,product_id,qty,unit_price) VALUES($1,$2,$3,$4)', [p.id, l.productId, l.qty, l.unitPrice]);
    return (await rows('UPDATE purchase_orders SET total=(SELECT sum(qty*unit_price) FROM po_lines WHERE po_id=$1) WHERE id=$1 RETURNING id,status,total::text', [p.id], c))[0];
  }); s.status(201).json(po);
}));
app.get(`${V}/purchase-orders`, auth(), wrap(async (_q, s) => s.json(await rows(
  `SELECT p.id,v.name AS vendor,p.total::text,p.status,i.id AS invoice_id,i.invoice_number,
   (SELECT json_agg(json_build_object('product',pr.name,'qty',l.qty,'unit_price',l.unit_price::text)) FROM po_lines l JOIN products pr ON pr.id=l.product_id WHERE l.po_id=p.id) AS lines
   FROM purchase_orders p JOIN vendors v ON v.id=p.vendor_id LEFT JOIN vendor_invoices i ON i.po_id=p.id ORDER BY p.id DESC LIMIT 100`))));
app.post(`${V}/purchase-orders/:id/decision`, auth(['manager']), wrap(async (q, s) => {
  const r = await tx(async c => {
    const po = await lockPO(c, q.params.id);
    if (po.status !== 'pending_approval') throw new Http(409, 'already_decided');
    if (po.created_by === q.user.id) throw new Http(403, 'self_approval_not_allowed');   // segregation of duties
    if (q.body.approve && q.user.role !== 'admin') { const o = (await rows('SELECT $1::numeric > approval_limit AS over FROM users WHERE id=$2', [po.total_t, q.user.id], c))[0]; if (o.over) throw new Http(403, 'over_approval_limit'); }
    const st = q.body.approve ? 'approved' : 'rejected';
    await c.query('UPDATE purchase_orders SET status=$1,decided_by=$2 WHERE id=$3', [st, q.user.id, po.id]); await audit(q.user.id, 'po_' + st, 'purchase_order', po.id, po.total_t, c); return { status: st };
  }); s.json(r);
}));
app.post(`${V}/purchase-orders/:id/receive`, auth(['warehouse']), wrap(async (q, s) => {
  const r = await tx(async c => {
    const po = await lockPO(c, q.params.id);
    if (po.status !== 'approved') throw new Http(409, 'not_receivable');   // blocks duplicate receipts
    for (const l of await rows('SELECT product_id,qty,unit_price::text AS up FROM po_lines WHERE po_id=$1 ORDER BY product_id', [po.id], c)) {
      await c.query('UPDATE products SET qty_on_hand=qty_on_hand+$1::int,inventory_value=inventory_value+($1::int*$2::numeric) WHERE id=$3', [l.qty, l.up, l.product_id]);
      await c.query('INSERT INTO stock_ledger(product_id,qty,value,ref_type,ref_id) VALUES($1,$2::int,$2::int*$3::numeric,$4,$5)', [l.product_id, l.qty, l.up, 'receipt', po.id]);
    }
    fault(q, 'after-stock');
    await post(c, 'goods_receipt', po.id, `Receipt PO#${po.id}`, [{ code: '1200', debit: po.total_t }, { code: '2100', credit: po.total_t }]);
    fault(q, 'after-journal');
    await c.query('INSERT INTO goods_receipts(po_id,received_by) VALUES($1,$2)', [po.id, q.user.id]);
    await c.query("UPDATE purchase_orders SET status='received' WHERE id=$1", [po.id]); await audit(q.user.id, 'receive', 'purchase_order', po.id, null, c); return { status: 'received' };
  }); s.json(r);
}));
app.post(`${V}/purchase-orders/:id/invoice`, auth(['finance']), wrap(async (q, s) => {
  const { invoiceNumber, amount } = q.body; if (!invoiceNumber?.trim() || !(+amount > 0)) throw new Http(400, 'invoiceNumber and amount required');
  const r = await tx(async c => {
    const po = await lockPO(c, q.params.id);
    if (po.status !== 'received') throw new Http(409, 'not_invoiceable');   // 3-way match step 1: goods must be received
    if (!(await rows('SELECT $1::numeric=$2::numeric AS ok', [amount, po.total_t], c))[0].ok) throw new Http(422, 'invoice_mismatch');   // step 2: invoice = PO value
    const i = (await rows('INSERT INTO vendor_invoices(po_id,vendor_id,invoice_number,amount) VALUES($1,$2,$3,$4) RETURNING id', [po.id, po.vendor_id, invoiceNumber.trim(), amount], c))[0];
    await post(c, 'vendor_invoice', i.id, `Invoice ${invoiceNumber}`, [{ code: '2100', debit: po.total_t }, { code: '2000', credit: po.total_t }]);
    await c.query("UPDATE purchase_orders SET status='invoiced' WHERE id=$1", [po.id]); await audit(q.user.id, 'invoice_posted', 'vendor_invoice', i.id, invoiceNumber, c); return { invoiceId: i.id };
  }); s.status(201).json(r);
}));
app.post(`${V}/invoices/:id/pay`, auth(['finance']), wrap(async (q, s) => {
  const r = await tx(async c => {
    const i = (await rows('SELECT *,amount::text AS amt FROM vendor_invoices WHERE id=$1 FOR UPDATE', [q.params.id], c))[0];
    if (!i) throw new Http(404, 'not_found'); if (i.status !== 'posted') throw new Http(409, 'already_paid');
    await post(c, 'payment', i.id, `Pay invoice ${i.invoice_number}`, [{ code: '2000', debit: i.amt }, { code: '1000', credit: i.amt }]);
    fault(q, 'after-journal');
    await c.query('INSERT INTO payments(invoice_id,amount) VALUES($1,$2)', [i.id, i.amt]);
    await c.query("UPDATE vendor_invoices SET status='paid' WHERE id=$1", [i.id]); await c.query("UPDATE purchase_orders SET status='paid' WHERE id=$1", [i.po_id]);
    await audit(q.user.id, 'invoice_paid', 'vendor_invoice', i.id, i.amt, c); return { status: 'paid' };
  }); s.json(r);
}));

// ---- Order-to-cash ----
app.post(`${V}/sales-orders`, auth(['sales']), wrap(async (q, s) => {
  const { customer, lines } = q.body;
  if (!customer?.trim() || !Array.isArray(lines) || !lines.length || lines.some(l => !Number.isInteger(l.productId) || !Number.isInteger(l.qty) || l.qty < 1)) throw new Http(400, 'customer and valid lines required');
  const r = await tx(async c => {
    const o = (await rows('INSERT INTO sales_orders(customer,total,cost,created_by) VALUES($1,0,0,$2) RETURNING id', [customer.trim(), q.user.id], c))[0];
    for (const l of [...lines].sort((a, b) => a.productId - b.productId)) {
      const p = (await rows('SELECT price,qty_on_hand,inventory_value FROM products WHERE id=$1 FOR UPDATE', [l.productId], c))[0];
      if (!p) throw new Http(404, 'product_not_found'); if (p.qty_on_hand < l.qty) throw new Http(409, 'insufficient_stock');
      const cost = (await rows('SELECT round($1::numeric*$2::int/$3::int,2)::text AS c', [p.inventory_value, l.qty, p.qty_on_hand], c))[0].c;   // moving-average cost
      await c.query('UPDATE products SET qty_on_hand=qty_on_hand-$1,inventory_value=inventory_value-$2::numeric WHERE id=$3', [l.qty, cost, l.productId]);
      await c.query('INSERT INTO stock_ledger(product_id,qty,value,ref_type,ref_id) VALUES($1,$2,-$3::numeric,$4,$5)', [l.productId, -l.qty, cost, 'sale', o.id]);
      await c.query('INSERT INTO sales_lines(order_id,product_id,qty,unit_price,cost) VALUES($1,$2,$3,$4,$5)', [o.id, l.productId, l.qty, p.price, cost]);
    }
    const t = (await rows('UPDATE sales_orders SET total=(SELECT sum(qty*unit_price) FROM sales_lines WHERE order_id=$1),cost=(SELECT sum(cost) FROM sales_lines WHERE order_id=$1) WHERE id=$1 RETURNING total::text,cost::text', [o.id], c))[0];
    await post(c, 'sales_order', o.id, `Sale SO#${o.id}`, [{ code: '1100', debit: t.total }, { code: '4000', credit: t.total }, { code: '5000', debit: t.cost }, { code: '1200', credit: t.cost }]);
    return { id: o.id, total: t.total, cost: t.cost };
  }); s.status(201).json(r);
}));
app.get(`${V}/sales-orders`, auth(), wrap(async (_q, s) => s.json(await rows('SELECT id,customer,total::text,cost::text,status FROM sales_orders ORDER BY id DESC LIMIT 100'))));
app.post(`${V}/sales-orders/:id/pay`, auth(['finance']), wrap(async (q, s) => {
  const r = await tx(async c => {
    const o = (await rows('SELECT id,status,total::text AS t FROM sales_orders WHERE id=$1 FOR UPDATE', [q.params.id], c))[0];
    if (!o) throw new Http(404, 'not_found'); if (o.status !== 'invoiced') throw new Http(409, 'already_paid');
    await post(c, 'customer_payment', o.id, `Receipt SO#${o.id}`, [{ code: '1000', debit: o.t }, { code: '1100', credit: o.t }]);
    await c.query("UPDATE sales_orders SET status='paid' WHERE id=$1", [o.id]); return { status: 'paid' };
  }); s.json(r);
}));

// ---- Finance: periods + reports ----
app.put(`${V}/periods/:period`, auth(['finance']), wrap(async (q, s) => {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(q.params.period) || !['open', 'closed'].includes(q.body.status)) throw new Http(400, 'bad period/status');
  if (q.body.status === 'open' && q.user.role !== 'admin') throw new Http(403, 'only_admin_can_reopen');
  await pool.query('INSERT INTO fin_periods VALUES($1,$2) ON CONFLICT(period) DO UPDATE SET status=$2', [q.params.period, q.body.status]);
  await audit(q.user.id, 'period_' + q.body.status, 'period', null, q.params.period); s.json({ ok: true });
}));
const TB = `SELECT a.code,a.name,a.type,coalesce(sum(l.debit),0)::text AS debit,coalesce(sum(l.credit),0)::text AS credit FROM accounts a LEFT JOIN journal_lines l ON l.account_id=a.id GROUP BY a.id ORDER BY a.code`;
app.get(`${V}/reports/trial-balance`, auth(['finance', 'manager']), wrap(async (_q, s) => {
  const r = await rows(TB), t = (await rows('SELECT coalesce(sum(debit),0)::text AS d,coalesce(sum(credit),0)::text AS c,coalesce(sum(debit),0)=coalesce(sum(credit),0) AS balanced FROM journal_lines'))[0];
  s.json({ accounts: r, total_debit: t.d, total_credit: t.c, balanced: t.balanced });
}));
app.get(`${V}/reports/inventory`, auth(['finance', 'manager', 'warehouse']), wrap(async (_q, s) => s.json((await rows('SELECT coalesce(sum(inventory_value),0)::text AS valuation FROM products'))[0])));
app.get(`${V}/reports/financials`, auth(['finance', 'manager']), wrap(async (_q, s) => {
  const accounts = await rows(TB);
  try { s.json(await (await fetch(`${process.env.AI_URL}/reports/financials`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ accounts }), signal: AbortSignal.timeout(3000) })).json()); }
  catch { s.json({ degraded: true, note: 'Reporting service unavailable', accounts }); }
}));
app.get(`${V}/reports/journal-export`, auth(['finance']), wrap(async (_q, s) => {   // accounting export (CSV)
  const r = await rows('SELECT e.id,e.ref_type,e.ref_id,a.code,l.debit::text,l.credit::text FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id JOIN accounts a ON a.id=l.account_id ORDER BY e.id,l.id');
  s.type('text/csv').send('entry,ref_type,ref_id,account,debit,credit\n' + r.map(x => `${x.id},${x.ref_type},${x.ref_id},${x.code},${x.debit},${x.credit}`).join('\n'));
}));

app.get(`${V}/reports/business`, auth(['finance','manager']), wrap(async (_q,s) => {
  const [data] = await rows(`SELECT
    (SELECT count(*)::int FROM purchase_orders) AS purchase_count,
    (SELECT coalesce(sum(total),0)::text FROM purchase_orders WHERE status <> 'rejected') AS purchase_value,
    (SELECT count(*)::int FROM sales_orders) AS sales_count,
    (SELECT coalesce(sum(total),0)::text FROM sales_orders) AS revenue,
    (SELECT coalesce(sum(cost),0)::text FROM sales_orders) AS cost,
    (SELECT coalesce(sum(inventory_value),0)::text FROM products) AS inventory_value,
    (SELECT count(*)::int FROM products WHERE qty_on_hand <= 5) AS low_stock`);
  const r = await fetch(`${process.env.AI_URL}/reports/business`, {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(3000)}).catch(()=>null);
  if (!r?.ok) throw new Http(503,'reporting_unavailable');
  s.json(await r.json());
}));
app.get(`${V}/reports/integrity`, auth(['finance','manager']), wrap(async (_q,s) => {
  const [r] = await rows(`SELECT
    (SELECT count(*)::int FROM (SELECT entry_id FROM journal_lines GROUP BY entry_id HAVING sum(debit) <> sum(credit)) x) AS unbalanced_entries,
    (SELECT count(*)::int FROM products p WHERE p.qty_on_hand <> (SELECT coalesce(sum(qty),0) FROM stock_ledger WHERE product_id=p.id) OR p.inventory_value <> (SELECT coalesce(sum(value),0) FROM stock_ledger WHERE product_id=p.id)) AS stock_mismatches,
    (SELECT count(*)::int FROM purchase_orders p WHERE p.status IN ('received','invoiced','paid') AND NOT EXISTS (SELECT 1 FROM goods_receipts g WHERE g.po_id=p.id)) AS missing_receipts`);
  s.json({...r, healthy:Object.values(r).every(v=>v===0)});
}));
app.use((err, req, res, _n) => {
  if (err instanceof Http) return res.status(err.status).json({ error: err.code });
  if (err.code === '23505') return res.status(409).json({ error: /invoice_number/.test(err.constraint || '') ? 'duplicate_invoice' : /payments/.test(err.constraint || '') ? 'already_paid' : 'duplicate' });
  if (err.code === '23503') return res.status(400).json({ error: 'unknown_reference' });
  if (err.code === '23514') return res.status(409).json({ error: 'constraint_violation' });
  if (err.code === 'P0001') return res.status(409).json({ error: 'unbalanced_journal' });
  console.error(JSON.stringify({ rid: req.id, err: err.message })); res.status(500).json({ error: 'Internal error', requestId: req.id });
});
const server = app.listen(process.env.PORT || 9101, () => console.log('API up'));
process.on('SIGTERM', () => server.close(() => pool.end()));
