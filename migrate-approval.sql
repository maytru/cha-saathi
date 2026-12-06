-- Adds the signup-approval columns to an EXISTING database. Existing users stay APPROVED.
-- Run once:  npx wrangler d1 execute cha-saathi-db --remote --file=migrate-approval.sql
ALTER TABLE users ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'APPROVED' CHECK (approval_status IN ('PENDING','APPROVED','REJECTED'));
ALTER TABLE users ADD COLUMN approved_by TEXT;
ALTER TABLE users ADD COLUMN approved_at_utc TEXT;
