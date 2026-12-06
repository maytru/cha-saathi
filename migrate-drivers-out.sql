-- Takes drivers out of an EXISTING database and adds the emergency-alert table.
-- Run once:  npx wrangler d1 execute cha-saathi-db --remote --file=migrate-drivers-out.sql
-- (Back up first if the data matters: the two DROP COLUMN lines cannot be undone.)
DELETE FROM users WHERE role='DRIVER';
ALTER TABLE vehicle_manifests DROP COLUMN driver_name;
ALTER TABLE vehicle_manifests DROP COLUMN driver_phone;
CREATE TABLE IF NOT EXISTS delivery_alerts (
  alert_id TEXT PRIMARY KEY,
  lot_id TEXT NOT NULL REFERENCES harvest_lots(lot_id),
  hour_mark INTEGER NOT NULL,
  hours_since_pluck REAL NOT NULL,
  created_at_utc TEXT NOT NULL,
  UNIQUE (lot_id, hour_mark)
);
