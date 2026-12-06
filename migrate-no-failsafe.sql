-- Removes the backup / failover feature from an EXISTING database. Run once:
--   npx wrangler d1 execute cha-saathi-db --remote --file=migrate-no-failsafe.sql
-- (Fresh installs just use schema.sql + seed.sql.)
DROP TABLE IF EXISTS failover_events;
DROP TABLE IF EXISTS contract_backups;
UPDATE flush_contracts SET status='ACTIVE' WHERE status IN ('BREACH_HOLD','FAILOVER_ACTIVE');
UPDATE harvest_lots SET status='IN_TRANSIT' WHERE status='REROUTED';
UPDATE vehicle_manifests SET status='IN_TRANSIT' WHERE status IN ('BREAKDOWN_SOS','REROUTED_BACKUP');
