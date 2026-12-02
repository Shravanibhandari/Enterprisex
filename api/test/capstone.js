// npm run test:capstone (API up, ALLOW_FAULT=1). Purchase-to-pay: every failure must leave inventory + ledger consistent.
const B = process.env.API || 'http://localhost:9101/api/v1', R = Date.now(), PW = 'password123';
const j = (p, o = {}) => fetch(B + p, { ...o, headers: { 'content-type': 'application/json', ...o.headers }, body: o.body && JSON.stringify(o.body) }).then(async r => { const t = await r.text(); let b; try { b = JSON.parse(t); } catch { b = t; } return { s: r.status, b }; });
const reg = async n => (await j('/auth/register', { method: 'POST', body: { email: `${n}${R}@t.test`, password: PW } })).b;
const login = async e => (await j('/auth/login', { method: 'POST', body: { email: e, password: PW } })).b.token;
const call = (tk, m, p, body, h) => j(p, { method: m, headers: { authorization: 'Bearer ' + tk, ...h }, body });
let fails = 0; const check = (n, got, want) => { const ok = got === want; if (!ok) fails++; console.log(ok ? 'PASS' : 'FAIL', n, got); };
const AE = process.env.ADMIN_EMAIL || 'admin@enterprisex.test';
await j('/auth/register', { method: 'POST', body: { email: AE, password: PW } }); const adm = await login(AE);
const mk = async (n, role, limit = 0) => { const u = await reg(n); await call(adm, 'PATCH', `/users/${u.user.id}`, { role, approvalLimit: limit }); return login(u.user.email); };
const [P, W, F, M, S] = [await mk('proc', 'procurement'), await mk('wh', 'warehouse'), await mk('fin', 'finance'), await mk('mgr', 'manager', 5000), await mk('sal', 'sales')];
const vendor = (await call(P, 'POST', '/vendors', { name: 'Acme ' + R })).b, prod = (await call(P, 'POST', '/products', { sku: 'SKU' + R, name: 'Widget', price: 150 })).b;
const prods = async () => (await call(F, 'GET', '/products')).b.find(x => x.id === prod.id);
const tb = async () => (await call(F, 'GET', '/reports/trial-balance')).b;
const newPO = async (qty, price) => (await call(P, 'POST', '/purchase-orders', { vendorId: vendor.id, lines: [{ productId: prod.id, qty, unitPrice: price }] })).b;
const approved = async (qty, price) => { const po = await newPO(qty, price); await call(M, 'POST', `/purchase-orders/${po.id}/decision`, { approve: true }); return po; };
// approvals
const po1 = await newPO(10, 100); check('PO total computed', po1.total, '1000.00');
check('procurement cannot approve', (await call(P, 'POST', `/purchase-orders/${po1.id}/decision`, { approve: true })).s, 403);
check('receive before approval -> 409', (await call(W, 'POST', `/purchase-orders/${po1.id}/receive`)).s, 409);
const big = await newPO(100, 100); check('over approval limit -> 403', (await call(M, 'POST', `/purchase-orders/${big.id}/decision`, { approve: true })).b.error, 'over_approval_limit');
check('manager approves within limit', (await call(M, 'POST', `/purchase-orders/${po1.id}/decision`, { approve: true })).s, 200);
check('sales cannot receive goods', (await call(S, 'POST', `/purchase-orders/${po1.id}/receive`)).s, 403);
// CAPSTONE: failure mid-workflow => nothing partially committed
const before = await tb();
check('injected failure after stock update -> 500', (await call(W, 'POST', `/purchase-orders/${po1.id}/receive`, undefined, { 'x-fault': 'after-stock' })).s, 500);
check('stock rolled back to 0', (await prods()).qty_on_hand, 0);
check('journal unchanged after failure', (await tb()).total_debit, before.total_debit);
check('injected failure after journal -> 500', (await call(W, 'POST', `/purchase-orders/${po1.id}/receive`, undefined, { 'x-fault': 'after-journal' })).s, 500);
check('still nothing committed', (await prods()).qty_on_hand, 0);
const rc = await Promise.all([1, 2, 3].map(() => call(W, 'POST', `/purchase-orders/${po1.id}/receive`)));
check('3 parallel receives: exactly one wins', rc.filter(r => r.s === 200).length, 1);
check('stock = 10, value = 1000.00', `${(await prods()).qty_on_hand}/${(await prods()).inventory_value}`, '10/1000.00');
// invoice matching
check('invoice mismatch -> 422', (await call(F, 'POST', `/purchase-orders/${po1.id}/invoice`, { invoiceNumber: 'INV' + R, amount: 999 })).s, 422);
const inv = (await call(F, 'POST', `/purchase-orders/${po1.id}/invoice`, { invoiceNumber: 'INV' + R, amount: 1000 })).b;
check('invoice posted', typeof inv.invoiceId, 'number');
check('same PO cannot be invoiced twice', (await call(F, 'POST', `/purchase-orders/${po1.id}/invoice`, { invoiceNumber: 'INV2' + R, amount: 1000 })).s, 409);
const po3 = await approved(1, 50); await call(W, 'POST', `/purchase-orders/${po3.id}/receive`);
check('duplicate invoice number (same vendor) -> 409', (await call(F, 'POST', `/purchase-orders/${po3.id}/invoice`, { invoiceNumber: 'INV' + R, amount: 50 })).b.error, 'duplicate_invoice');
// payment
const tb2 = await tb();
check('failure during payment -> 500', (await call(F, 'POST', `/invoices/${inv.invoiceId}/pay`, undefined, { 'x-fault': 'after-journal' })).s, 500);
check('ledger unchanged after failed payment', (await tb()).total_credit, tb2.total_credit);
check('pay invoice', (await call(F, 'POST', `/invoices/${inv.invoiceId}/pay`)).s, 200);
check('double payment -> 409', (await call(F, 'POST', `/invoices/${inv.invoiceId}/pay`)).s, 409);
// order-to-cash + valuation
const so = (await call(S, 'POST', '/sales-orders', { customer: 'Zed', lines: [{ productId: prod.id, qty: 4 }] })).b;
check('sale: revenue 600.00, COGS 381.82 (avg cost 1050/11 x 4)', `${so.total}/${so.cost}`, '600.00/381.82');
const afterSale = await prods(); check('stock 7 / value 668.18 left', `${afterSale.qty_on_hand}/${afterSale.inventory_value}`, '7/668.18');
check('oversell -> 409, stock untouched', `${(await call(S, 'POST', '/sales-orders', { customer: 'Y', lines: [{ productId: prod.id, qty: 999 }] })).s}/${(await prods()).qty_on_hand}`, '409/7');
check('customer payment', (await call(F, 'POST', `/sales-orders/${so.id}/pay`)).s, 200);
// periods
const po4 = await approved(1, 10), cur = new Date().toISOString().slice(0, 7);
await call(F, 'PUT', `/periods/${cur}`, { status: 'closed' });
check('closed period blocks posting', (await call(W, 'POST', `/purchase-orders/${po4.id}/receive`)).b.error, 'period_closed');
check('finance cannot reopen period', (await call(F, 'PUT', `/periods/${cur}`, { status: 'open' })).s, 403);
await call(adm, 'PUT', `/periods/${cur}`, { status: 'open' });
// integrity reports
const t = await tb(); check('trial balance balanced', t.balanced, true);
const inventoryAcct = t.accounts.find(a => a.code === '1200'), val = (await call(F, 'GET', '/reports/inventory')).b.valuation;
check('inventory account == stock valuation', (Number(inventoryAcct.debit) - Number(inventoryAcct.credit)).toFixed(2), Number(val).toFixed(2));
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
