-- Adds normal vs emergency sell offers and automatic listing after a factory breakdown to an EXISTING database.
-- Run once:  npx wrangler d1 execute cha-saathi-db --remote --file=migrate-sell-offers.sql
-- Offers that already exist were emergency offers, so they stay EMERGENCY.
ALTER TABLE emergency_offers ADD COLUMN offer_kind TEXT NOT NULL DEFAULT 'EMERGENCY' CHECK (offer_kind IN ('STANDARD','EMERGENCY'));
ALTER TABLE emergency_offers ADD COLUMN source_lot_id TEXT REFERENCES harvest_lots(lot_id);
ALTER TABLE emergency_offers ADD COLUMN reason TEXT;
CREATE INDEX IF NOT EXISTS idx_offers_source ON emergency_offers(source_lot_id);
