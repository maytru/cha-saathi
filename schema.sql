-- Cha Saathi schema (SQLite / Cloudflare D1). Timestamps: ISO-8601 UTC TEXT.
PRAGMA foreign_keys = ON;

CREATE TABLE users (
  user_id TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('SELLER','SHG_COORD','BUYER')),
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  preferred_lang TEXT NOT NULL DEFAULT 'bn' CHECK (preferred_lang IN ('bn','en','ne')),
  district TEXT NOT NULL CHECK (district IN ('JALPAIGURI','DARJEELING_HILLS','DARJEELING_TERAI')),
  shg_cluster_id TEXT,
  tea_board_qr_card_no TEXT,                     -- optional, self-reported by the grower. The app never verifies it, so it never shows a 'registered' badge
  factory_reg_id TEXT,
  pin_hash TEXT,
  approval_status TEXT NOT NULL DEFAULT 'APPROVED' CHECK (approval_status IN ('PENDING','APPROVED','REJECTED')),  -- self-signups start PENDING
  approved_by TEXT,                              -- coordinator user_id, or 'ADMIN'
  approved_at_utc TEXT,
  created_at_utc TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE photos (
  photo_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(user_id),
  data_url TEXT NOT NULL,
  created_at_utc TEXT NOT NULL
);

CREATE TABLE plots (
  plot_id TEXT PRIMARY KEY,
  seller_id TEXT NOT NULL REFERENCES users(user_id),
  plot_name TEXT NOT NULL,
  acreage REAL NOT NULL CHECK (acreage > 0),
  elevation_zone TEXT NOT NULL CHECK (elevation_zone IN ('PLAINS','HILLS')),
  cultivars_json TEXT NOT NULL DEFAULT '[]',
  phi_unlock_utc TEXT,
  banned_chemical_lock INTEGER NOT NULL DEFAULT 0 CHECK (banned_chemical_lock IN (0,1)),
  compliance_status TEXT NOT NULL DEFAULT 'COMPLIANT' CHECK (compliance_status IN ('COMPLIANT','WARNING_7D','LOCKED'))
);

CREATE TABLE winter_pruning_passports (
  passport_id TEXT PRIMARY KEY,
  plot_id TEXT NOT NULL REFERENCES plots(plot_id),
  season_year INTEGER NOT NULL,
  pruning_type TEXT NOT NULL CHECK (pruning_type IN ('LIGHT_PRUNE','DEEP_SKIFF','MEDIUM_SKIFF','UNPRUNED')),
  completed_at_utc TEXT NOT NULL,
  proof_photo_webp_ref TEXT,
  verified_by_shg_id TEXT REFERENCES users(user_id),
  verification_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (verification_status IN ('PENDING','VERIFIED','REJECTED')),
  UNIQUE (plot_id, season_year)
);

CREATE TABLE ppc_chemicals (
  chemical_name TEXT PRIMARY KEY,
  phi_days INTEGER NOT NULL,
  is_ppc_approved INTEGER NOT NULL CHECK (is_ppc_approved IN (0,1)),
  is_organic INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE spray_logs (
  spray_id TEXT PRIMARY KEY,
  plot_id TEXT NOT NULL REFERENCES plots(plot_id),
  chemical_name TEXT NOT NULL,
  is_ppc_approved INTEGER NOT NULL CHECK (is_ppc_approved IN (0,1)),
  phi_days INTEGER NOT NULL,
  sprayed_at_utc TEXT NOT NULL,
  unlocks_at_utc TEXT NOT NULL,
  bottle_photo_webp_ref TEXT
);

CREATE TABLE mrl_passes (
  mrl_pass_id TEXT PRIMARY KEY,
  shg_cluster_id TEXT NOT NULL,
  nabl_ulr_number TEXT NOT NULL UNIQUE,
  nabl_verify_url TEXT,
  lab_name TEXT,
  report_pdf_ref TEXT,
  uploaded_by_shg_id TEXT NOT NULL REFERENCES users(user_id),
  verified_by_buyer_id TEXT REFERENCES users(user_id),
  sampled_at_utc TEXT NOT NULL,
  valid_until_utc TEXT NOT NULL,
  total_cost_inr REAL NOT NULL DEFAULT 0,
  member_count INTEGER NOT NULL DEFAULT 1 CHECK (member_count > 0),
  status TEXT NOT NULL DEFAULT 'PENDING_FACTORY_VERIFY' CHECK (status IN ('PENDING_FACTORY_VERIFY','VALID','EXPIRED','REVOKED'))
);

CREATE TABLE mrl_pass_plots (
  mrl_pass_id TEXT NOT NULL REFERENCES mrl_passes(mrl_pass_id),
  plot_id TEXT NOT NULL REFERENCES plots(plot_id),
  plot_pass_status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (plot_pass_status IN ('ACTIVE','SUSPENDED_PHI')),
  PRIMARY KEY (mrl_pass_id, plot_id)
);

CREATE TABLE cultivation_protocols (
  protocol_id TEXT PRIMARY KEY,
  created_by_id TEXT NOT NULL REFERENCES users(user_id),
  protocol_name TEXT NOT NULL,
  required_pruning_type TEXT,
  allowed_chemicals_json TEXT NOT NULL DEFAULT '[]',
  irrigation_rule TEXT,
  shade_canopy_rule TEXT,
  audit_interval_days INTEGER NOT NULL DEFAULT 30,
  min_compliance_score INTEGER NOT NULL DEFAULT 85
);

CREATE TABLE flush_contracts (
  contract_id TEXT PRIMARY KEY,
  contract_tier TEXT NOT NULL CHECK (contract_tier IN ('MONTHLY_30D','FLUSH_QUARTERLY')),
  primary_buyer_id TEXT NOT NULL REFERENCES users(user_id),
  primary_seller_id TEXT NOT NULL REFERENCES users(user_id),
  primary_plot_id TEXT NOT NULL REFERENCES plots(plot_id),
  shg_cluster_id TEXT,
  protocol_id TEXT REFERENCES cultivation_protocols(protocol_id),
  tea_type TEXT NOT NULL CHECK (tea_type IN ('CTC','ORTHODOX','OOLONG','GREEN','WHITE')),
  flush_season TEXT NOT NULL CHECK (flush_season IN ('FIRST','SECOND','MONSOON','AUTUMN')),
  flush_start_utc TEXT NOT NULL,
  flush_end_utc TEXT NOT NULL,
  committed_flush_kg REAL NOT NULL CHECK (committed_flush_kg > 0),
  pricing_mode TEXT NOT NULL DEFAULT 'FLOATING_BENCHMARK_PLUS_BONUS' CHECK (pricing_mode = 'FLOATING_BENCHMARK_PLUS_BONUS'),
  guaranteed_flc_bonus REAL NOT NULL DEFAULT 0,
  mrl_cost_split_mode TEXT NOT NULL DEFAULT 'SHG_POOL' CHECK (mrl_cost_split_mode IN ('SHG_POOL','CO_FUNDED_50_50','FACTORY_COVERED')),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISPUTE_HOLD','COMPLETED','EXPIRED')),
  CHECK (julianday(flush_end_utc) - julianday(flush_start_utc) BETWEEN 28.0 AND 100.0)
);

CREATE TABLE compliance_audits (
  audit_id TEXT PRIMARY KEY,
  flush_contract_id TEXT REFERENCES flush_contracts(contract_id),
  plot_id TEXT NOT NULL REFERENCES plots(plot_id),
  inspector_id TEXT NOT NULL REFERENCES users(user_id),
  inspector_role TEXT NOT NULL CHECK (inspector_role IN ('SHG_COORD','BUYER')),
  audit_stage TEXT NOT NULL CHECK (audit_stage IN ('WINTER_PRUNING','ROUTINE_FIELD','PRE_HARVEST_GATE')),
  pruning_compliant INTEGER NOT NULL DEFAULT 1,
  chemical_store_compliant INTEGER NOT NULL DEFAULT 1,
  weed_shade_compliant INTEGER NOT NULL DEFAULT 1,
  compliance_score INTEGER NOT NULL CHECK (compliance_score BETWEEN 0 AND 100),
  proof_photo_webp_ref TEXT,
  verdict TEXT NOT NULL CHECK (verdict IN ('PASS','WARNING_7D','FAIL_LOCK')),
  audited_at_utc TEXT NOT NULL
);

CREATE TABLE factory_orders (
  order_id TEXT PRIMARY KEY,
  buyer_id TEXT NOT NULL REFERENCES users(user_id),
  order_lane TEXT NOT NULL CHECK (order_lane IN ('FLUSH_CALLOFF','OPEN_SPOT')),
  contract_id TEXT REFERENCES flush_contracts(contract_id),
  tea_type TEXT NOT NULL,
  flush_season TEXT NOT NULL,
  required_shoot_cut TEXT NOT NULL CHECK (required_shoot_cut IN ('BUD_ONLY','1_PLUS_BUD','2_PLUS_BUD','3_4_MATURE')),
  required_pruning_type TEXT,
  target_cultivars_json TEXT NOT NULL DEFAULT '[]',
  active_benchmark_inr REAL NOT NULL,
  base_rate_inr REAL NOT NULL,
  flc_bonus_threshold_pct REAL NOT NULL DEFAULT 60,
  flc_bonus_inr REAL NOT NULL DEFAULT 0,
  target_kg REAL NOT NULL,
  pickup_cutoff_utc TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','FILLED','CLOSED')),
  placed_at_utc TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  order_kind TEXT NOT NULL DEFAULT 'STANDARD' CHECK (order_kind IN ('STANDARD','ADVANCE_30D','EMERGENCY')),
  CHECK ((order_lane = 'FLUSH_CALLOFF' AND contract_id IS NOT NULL) OR (order_lane = 'OPEN_SPOT' AND contract_id IS NULL))
);

CREATE TABLE vehicle_manifests (
  manifest_id TEXT PRIMARY KEY,
  shg_cluster_id TEXT NOT NULL,
  coordinator_id TEXT NOT NULL REFERENCES users(user_id),
  vehicle_no TEXT NOT NULL DEFAULT '',  -- optional note typed by the SHG coordinator
  fixed_fee_inr_per_kg REAL NOT NULL DEFAULT 0,
  target_buyer_id TEXT NOT NULL REFERENCES users(user_id),
  departed_hub_utc TEXT,
  arrived_gate_utc TEXT,
  status TEXT NOT NULL DEFAULT 'STAGING' CHECK (status IN ('STAGING','IN_TRANSIT','DELIVERED')),
  manifest_qr_payload TEXT
);

CREATE TABLE harvest_lots (
  lot_id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES factory_orders(order_id),
  plot_id TEXT NOT NULL REFERENCES plots(plot_id),
  seller_id TEXT NOT NULL REFERENCES users(user_id),
  active_buyer_id TEXT NOT NULL REFERENCES users(user_id),
  mrl_pass_id TEXT REFERENCES mrl_passes(mrl_pass_id),
  manifest_id TEXT REFERENCES vehicle_manifests(manifest_id),
  committed_kg REAL NOT NULL CHECK (committed_kg > 0),
  crate_count INTEGER NOT NULL DEFAULT 1,
  pluck_start_utc TEXT NOT NULL,
  freshness_deadline_utc TEXT NOT NULL,
  assigned_trough TEXT,
  dispatch_qr_payload TEXT,
  status TEXT NOT NULL DEFAULT 'PLUCKING' CHECK (status IN ('PLUCKING','AT_SHG_HUB','IN_TRANSIT','GRADED','REJECTED'))
);

CREATE TABLE weighbridge_receipts (
  receipt_id TEXT PRIMARY KEY,
  lot_id TEXT NOT NULL UNIQUE REFERENCES harvest_lots(lot_id),
  buyer_id TEXT NOT NULL REFERENCES users(user_id),
  seller_id TEXT NOT NULL REFERENCES users(user_id),
  graded_at_utc TEXT NOT NULL,
  gross_kg REAL NOT NULL,
  moisture_cut_pct REAL NOT NULL DEFAULT 0,
  net_kg REAL NOT NULL,
  flc_pct REAL NOT NULL CHECK (flc_pct BETWEEN 0 AND 100),
  damaged_leaf_pct REAL NOT NULL DEFAULT 0,
  tray_photo_webp_ref TEXT,
  applied_rate_inr REAL NOT NULL,
  total_payout_inr REAL NOT NULL,
  dbt_upi_utr TEXT,
  paid_at_utc TEXT,
  ledger_exported_at_utc TEXT,
  payment_status TEXT NOT NULL DEFAULT 'UNPAID' CHECK (payment_status IN ('UNPAID','PAID_CLAIMED','CONFIRMED','DISPUTED')),
  payment_claimed_at_utc TEXT,
  payment_confirmed_at_utc TEXT,
  payment_note TEXT
);

CREATE INDEX idx_lots_status ON harvest_lots(status, pluck_start_utc);
CREATE INDEX idx_receipts_buyer ON weighbridge_receipts(buyer_id);
CREATE INDEX idx_receipts_seller ON weighbridge_receipts(seller_id);

-- Monthly district benchmark price, typed in by the SHG coordinator from the Tea Board notice (never hardcoded).
CREATE TABLE benchmark_prices (
  district TEXT NOT NULL CHECK (district IN ('JALPAIGURI','DARJEELING_HILLS','DARJEELING_TERAI')),
  month TEXT NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  mbp_inr REAL NOT NULL CHECK (mbp_inr > 0),
  source_note TEXT,
  entered_by TEXT NOT NULL REFERENCES users(user_id),
  updated_at_utc TEXT NOT NULL,
  PRIMARY KEY (district, month)
);

-- The SHG's own minimum price per tea type. The app refuses values below the benchmark.
CREATE TABLE shg_price_rules (
  shg_cluster_id TEXT NOT NULL,
  tea_type TEXT NOT NULL,
  min_price_inr REAL NOT NULL CHECK (min_price_inr > 0),
  set_by TEXT NOT NULL REFERENCES users(user_id),
  set_at_utc TEXT NOT NULL,
  PRIMARY KEY (shg_cluster_id, tea_type)
);

-- Distance from an SHG hub to a factory, typed in by the SHG coordinator. Used only to rank incoming lots (quality + reliability + distance). Price is never used.
CREATE TABLE hub_distances (
  shg_cluster_id TEXT NOT NULL,
  buyer_id TEXT NOT NULL REFERENCES users(user_id),
  km REAL NOT NULL CHECK (km > 0 AND km < 1000),
  entered_by TEXT NOT NULL REFERENCES users(user_id),
  updated_at_utc TEXT NOT NULL,
  PRIMARY KEY (shg_cluster_id, buyer_id)
);

-- Emergency alerts: once a lot is 9 h past the start of plucking and the SHG coordinator has not marked it as
-- reached the factory, sweep() creates one row per whole hour (hour_mark 9, 10, 11 ...). UNIQUE keeps a repeat sweep from doubling it.
CREATE TABLE delivery_alerts (
  alert_id TEXT PRIMARY KEY,
  lot_id TEXT NOT NULL REFERENCES harvest_lots(lot_id),
  hour_mark INTEGER NOT NULL,
  hours_since_pluck REAL NOT NULL,
  created_at_utc TEXT NOT NULL,
  UNIQUE (lot_id, hour_mark)
);

-- Records when a grower accepted an order. Drives emergency-order eligibility (30-day-ahead order accepted in the last 3 months).
CREATE TABLE order_acceptances (
  acceptance_id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES factory_orders(order_id),
  seller_id TEXT NOT NULL REFERENCES users(user_id),
  lot_id TEXT,
  accepted_at_utc TEXT NOT NULL
);
CREATE INDEX idx_acceptances_seller ON order_acceptances(seller_id, accepted_at_utc);

-- Excess-yield offers from growers, delivery within 12 hours. A factory accepting one creates an EMERGENCY order and a lot.
CREATE TABLE emergency_offers (
  offer_id TEXT PRIMARY KEY,
  seller_id TEXT NOT NULL REFERENCES users(user_id),
  plot_id TEXT NOT NULL REFERENCES plots(plot_id),
  tea_type TEXT NOT NULL,
  kg REAL NOT NULL CHECK (kg > 0),
  ask_rate_inr REAL NOT NULL CHECK (ask_rate_inr > 0),
  placed_at_utc TEXT NOT NULL,
  deliver_by_utc TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','ACCEPTED','EXPIRED')),
  accepted_by TEXT REFERENCES users(user_id),
  accepted_at_utc TEXT,
  order_id TEXT,
  lot_id TEXT,
  offer_kind TEXT NOT NULL DEFAULT 'EMERGENCY' CHECK (offer_kind IN ('STANDARD','EMERGENCY')),  -- STANDARD needs a 30-day-ahead order (grower and factory); EMERGENCY needs none
  source_lot_id TEXT REFERENCES harvest_lots(lot_id),   -- set when a factory breakdown lists an existing lot
  reason TEXT                                            -- 'FACTORY_BREAKDOWN' for automatic listings
);
CREATE INDEX idx_offers_source ON emergency_offers(source_lot_id);

-- Which of the factory's earlier buy orders were reduced when it accepted a sell offer (the factory chooses).
CREATE TABLE offer_reductions (
  reduction_id TEXT PRIMARY KEY,
  offer_id TEXT NOT NULL REFERENCES emergency_offers(offer_id),
  order_id TEXT NOT NULL REFERENCES factory_orders(order_id),
  kg REAL NOT NULL CHECK (kg > 0),
  before_kg REAL NOT NULL,
  after_kg REAL NOT NULL,
  closed INTEGER NOT NULL DEFAULT 0,
  created_at_utc TEXT NOT NULL
);
CREATE INDEX idx_reductions_offer ON offer_reductions(offer_id);
