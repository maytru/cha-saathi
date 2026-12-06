-- Adds the record of buy-order reductions made when a factory accepts a sell offer, to an EXISTING database.
-- Run once:  npx wrangler d1 execute cha-saathi-db --remote --file=migrate-offer-reductions.sql
CREATE TABLE IF NOT EXISTS offer_reductions (
  reduction_id TEXT PRIMARY KEY,
  offer_id TEXT NOT NULL REFERENCES emergency_offers(offer_id),
  order_id TEXT NOT NULL REFERENCES factory_orders(order_id),
  kg REAL NOT NULL CHECK (kg > 0),
  before_kg REAL NOT NULL,
  after_kg REAL NOT NULL,
  closed INTEGER NOT NULL DEFAULT 0,
  created_at_utc TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reductions_offer ON offer_reductions(offer_id);
