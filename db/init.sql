CREATE TABLE users(id SERIAL PRIMARY KEY,email TEXT UNIQUE NOT NULL,password_hash TEXT NOT NULL,
 role TEXT NOT NULL DEFAULT 'staff' CHECK(role IN('staff','procurement','warehouse','sales','finance','manager','admin')),
 approval_limit NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK(approval_limit>=0));
CREATE TABLE accounts(id SERIAL PRIMARY KEY,code TEXT UNIQUE NOT NULL,name TEXT NOT NULL,
 type TEXT NOT NULL CHECK(type IN('asset','liability','equity','revenue','expense')));
INSERT INTO accounts(code,name,type) VALUES('1000','Cash / Bank','asset'),('1100','Accounts Receivable','asset'),('1200','Inventory','asset'),
 ('2000','Accounts Payable','liability'),('2100','GRNI (Goods Received Not Invoiced)','liability'),('4000','Sales Revenue','revenue'),('5000','Cost of Goods Sold','expense');
CREATE TABLE fin_periods(period TEXT PRIMARY KEY,status TEXT NOT NULL CHECK(status IN('open','closed')));
CREATE TABLE vendors(id SERIAL PRIMARY KEY,name TEXT UNIQUE NOT NULL,email TEXT);
CREATE TABLE products(id SERIAL PRIMARY KEY,sku TEXT UNIQUE NOT NULL,name TEXT NOT NULL,price NUMERIC(14,2) NOT NULL CHECK(price>=0),
 qty_on_hand INT NOT NULL DEFAULT 0 CHECK(qty_on_hand>=0),inventory_value NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK(inventory_value>=0));
CREATE TABLE stock_ledger(id SERIAL PRIMARY KEY,product_id INT NOT NULL REFERENCES products(id),qty INT NOT NULL,value NUMERIC(14,2) NOT NULL,
 ref_type TEXT NOT NULL,ref_id INT NOT NULL,at TIMESTAMPTZ DEFAULT now());
CREATE TABLE purchase_orders(id SERIAL PRIMARY KEY,vendor_id INT NOT NULL REFERENCES vendors(id),total NUMERIC(14,2) NOT NULL DEFAULT 0,
 status TEXT NOT NULL DEFAULT 'pending_approval' CHECK(status IN('pending_approval','approved','rejected','received','invoiced','paid')),
 created_by INT NOT NULL REFERENCES users(id),decided_by INT REFERENCES users(id),created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE po_lines(id SERIAL PRIMARY KEY,po_id INT NOT NULL REFERENCES purchase_orders(id),product_id INT NOT NULL REFERENCES products(id),
 qty INT NOT NULL CHECK(qty>0),unit_price NUMERIC(14,2) NOT NULL CHECK(unit_price>0));
CREATE TABLE goods_receipts(id SERIAL PRIMARY KEY,po_id INT UNIQUE NOT NULL REFERENCES purchase_orders(id),received_by INT REFERENCES users(id),at TIMESTAMPTZ DEFAULT now());
CREATE TABLE vendor_invoices(id SERIAL PRIMARY KEY,po_id INT UNIQUE NOT NULL REFERENCES purchase_orders(id),vendor_id INT NOT NULL REFERENCES vendors(id),
 invoice_number TEXT NOT NULL,amount NUMERIC(14,2) NOT NULL,status TEXT NOT NULL DEFAULT 'posted' CHECK(status IN('posted','paid')),
 UNIQUE(vendor_id,invoice_number));   -- duplicate invoice posting blocked by the DB
CREATE TABLE payments(id SERIAL PRIMARY KEY,invoice_id INT UNIQUE NOT NULL REFERENCES vendor_invoices(id),amount NUMERIC(14,2) NOT NULL,at TIMESTAMPTZ DEFAULT now());
CREATE TABLE sales_orders(id SERIAL PRIMARY KEY,customer TEXT NOT NULL,total NUMERIC(14,2) NOT NULL,cost NUMERIC(14,2) NOT NULL,
 status TEXT NOT NULL DEFAULT 'invoiced' CHECK(status IN('invoiced','paid')),created_by INT REFERENCES users(id),created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE sales_lines(id SERIAL PRIMARY KEY,order_id INT NOT NULL REFERENCES sales_orders(id),product_id INT NOT NULL REFERENCES products(id),
 qty INT NOT NULL CHECK(qty>0),unit_price NUMERIC(14,2) NOT NULL,cost NUMERIC(14,2) NOT NULL);
CREATE TABLE journal_entries(id SERIAL PRIMARY KEY,ref_type TEXT NOT NULL,ref_id INT NOT NULL,memo TEXT,at TIMESTAMPTZ DEFAULT now());
CREATE TABLE journal_lines(id SERIAL PRIMARY KEY,entry_id INT NOT NULL REFERENCES journal_entries(id),account_id INT NOT NULL REFERENCES accounts(id),
 debit NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK(debit>=0),credit NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK(credit>=0),CHECK(debit=0 OR credit=0));
CREATE INDEX idx_jl_entry ON journal_lines(entry_id);
CREATE INDEX idx_jl_acct ON journal_lines(account_id);
-- Ledger can NEVER be unbalanced: checked at COMMIT for every entry
CREATE FUNCTION chk_balance() RETURNS trigger AS $$ BEGIN
 IF (SELECT coalesce(sum(debit),0)<>coalesce(sum(credit),0) FROM journal_lines WHERE entry_id=NEW.entry_id) THEN
  RAISE EXCEPTION 'unbalanced journal entry %',NEW.entry_id; END IF; RETURN NULL; END $$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER trg_balance AFTER INSERT ON journal_lines DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION chk_balance();
CREATE TABLE audit_log(id SERIAL PRIMARY KEY,actor_id INT,action TEXT NOT NULL,entity TEXT NOT NULL,entity_id INT,detail TEXT,at TIMESTAMPTZ DEFAULT now());
