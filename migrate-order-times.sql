-- Adds order-placed time, order kind, acceptances and emergency offers to an EXISTING database.
-- Run once:  npx wrangler d1 execute cha-saathi-db --remote --file=migrate-order-times.sql
ALTER TABLE factory_orders ADD COLUMN placed_at_utc TEXT;
ALTER TABLE factory_orders ADD COLUMN order_kind TEXT NOT NULL DEFAULT 'STANDARD';
UPDATE factory_orders SET placed_at_utc = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE placed_at_utc IS NULL;
CREATE TABLE IF NOT EXISTS order_acceptances (acceptance_id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES factory_orders(order_id), seller_id TEXT NOT NULL REFERENCES users(user_id), lot_id TEXT, accepted_at_utc TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_acceptances_seller ON order_acceptances(seller_id, accepted_at_utc);
CREATE TABLE IF NOT EXISTS emergency_offers (offer_id TEXT PRIMARY KEY, seller_id TEXT NOT NULL REFERENCES users(user_id), plot_id TEXT NOT NULL REFERENCES plots(plot_id), tea_type TEXT NOT NULL, kg REAL NOT NULL CHECK (kg > 0), ask_rate_inr REAL NOT NULL CHECK (ask_rate_inr > 0), placed_at_utc TEXT NOT NULL, deliver_by_utc TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','ACCEPTED','EXPIRED')), accepted_by TEXT REFERENCES users(user_id), accepted_at_utc TEXT, order_id TEXT, lot_id TEXT);
