-- Upgrade an existing database from the previous version (keeps all other data).
DROP TABLE IF EXISTS contract_breaches;          -- breach penalties and the rating system are gone
CREATE TABLE IF NOT EXISTS hub_distances (
  shg_cluster_id TEXT NOT NULL,
  buyer_id TEXT NOT NULL REFERENCES users(user_id),
  km REAL NOT NULL CHECK (km > 0 AND km < 1000),
  entered_by TEXT NOT NULL REFERENCES users(user_id),
  updated_at_utc TEXT NOT NULL,
  PRIMARY KEY (shg_cluster_id, buyer_id)
);
