-- Demo data for Jalpaiguri (Dooars) and Darjeeling Hills.
INSERT INTO ppc_chemicals VALUES
 ('Azadirachtin 1 EC',0,1,1),('Azadirachtin 5 EC',0,1,1),('Bifenthrin 8 SC',5,1,0),('Dicofol 18.5 EC',5,1,0),
 ('Copper Oxychloride',7,1,0),('Deltamethrin 2.8 EC',10,1,0),('Clothianidin 50 WDG',21,1,0),('Monocrotophos',0,0,0);

INSERT INTO users(user_id,role,full_name,phone,preferred_lang,district,shg_cluster_id,tea_board_qr_card_no,factory_reg_id) VALUES
 ('U1','SELLER','Ramesh Roy','+919000000001','bn','JALPAIGURI','JPG-SHG-012','WB-JPG-STG-04182',NULL),
 ('U2','SELLER','Pemba Sherpa','+919000000002','ne','DARJEELING_HILLS','DJG-SHG-004',NULL,NULL),
 ('U3','SHG_COORD','Sunita Barman','+919000000003','bn','JALPAIGURI','JPG-SHG-012',NULL,NULL),
 ('U4','BUYER','Dooars Valley BLF','+919000000004','bn','JALPAIGURI',NULL,NULL,'FAC-DVB-01'),
 ('U5','BUYER','Jalpaiguri Co-op Mini Factory','+919000000005','bn','JALPAIGURI',NULL,NULL,'FAC-JCM-02'),
 ('U6','BUYER','Mirik Heritage Orthodox Unit','+919000000006','ne','DARJEELING_HILLS',NULL,NULL,'FAC-MHO-03'),
 ('U8','SELLER','Sunil Das','+919000000008','bn','JALPAIGURI','JPG-SHG-012','WB-JPG-STG-04190',NULL),
 ('U9','SELLER','Anita Oraon','+919000000009','bn','JALPAIGURI','JPG-SHG-012',NULL,NULL),
 ('U10','SHG_COORD','Dawa Lama','+919000000010','ne','DARJEELING_HILLS','DJG-SHG-004',NULL,NULL);

INSERT INTO plots VALUES
 ('P1','U1','Maynaguri Block-A',1.8,'PLAINS','["TV23","TV25"]',NULL,0,'COMPLIANT'),
 ('P2','U2','Mirik Slope-2',1.1,'HILLS','["AV2","P312"]',NULL,0,'COMPLIANT'),
 ('P3','U8','Maynaguri Block-B',1.2,'PLAINS','["TV23"]',NULL,0,'COMPLIANT'),
 ('P4','U9','Mal Block-C',0.9,'PLAINS','["TV25"]',NULL,0,'COMPLIANT');

INSERT INTO winter_pruning_passports VALUES
 ('PP1','P1',2026,'LIGHT_PRUNE','2026-01-20T06:00:00.000Z','seed-pruning-p1','U3','VERIFIED'),
 ('PP2','P2',2026,'UNPRUNED','2026-01-25T06:00:00.000Z','seed-pruning-p2','U10','VERIFIED');

-- ₹6,500 / 30 growers = ₹217 each. Valid pass covers P1, P3, P4.
INSERT INTO mrl_passes VALUES
 ('M1','JPG-SHG-012','TC-88412600000142F','https://nabl-india.org/verify/TC-88412600000142F','Tocklai Tea Research Lab',NULL,'U3','U4',
  strftime('%Y-%m-%dT%H:%M:%fZ','now','-20 days'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+70 days'),6500,30,'VALID');
INSERT INTO mrl_pass_plots(mrl_pass_id,plot_id) VALUES ('M1','P1'),('M1','P3'),('M1','P4');

INSERT INTO cultivation_protocols VALUES
 ('PR1','U4','Dooars CTC Standard','LIGHT_PRUNE','["Azadirachtin 5 EC","Bifenthrin 8 SC","Copper Oxychloride"]','Rain-fed + drip in dry spell','Shade canopy 30-40%',30,85);

INSERT INTO flush_contracts VALUES
 ('FQ-01','FLUSH_QUARTERLY','U4','U1','P1','JPG-SHG-012','PR1','CTC','SECOND',
  strftime('%Y-%m-%dT%H:%M:%fZ','now','-10 days'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+80 days'),6000,'FLOATING_BENCHMARK_PLUS_BONUS',4,'SHG_POOL','ACTIVE'),
 ('M30-01','MONTHLY_30D','U6','U2','P2','DJG-SHG-004',NULL,'ORTHODOX','SECOND',
  strftime('%Y-%m-%dT%H:%M:%fZ','now','-5 days'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+25 days'),1200,'FLOATING_BENCHMARK_PLUS_BONUS',6,'CO_FUNDED_50_50','ACTIVE');

INSERT INTO factory_orders(order_id,buyer_id,order_lane,contract_id,tea_type,flush_season,required_shoot_cut,required_pruning_type,target_cultivars_json,active_benchmark_inr,base_rate_inr,flc_bonus_threshold_pct,flc_bonus_inr,target_kg,pickup_cutoff_utc,status) VALUES
 ('O1','U4','FLUSH_CALLOFF','FQ-01','CTC','SECOND','2_PLUS_BUD','LIGHT_PRUNE','["TV23","TV25"]',34,36,60,4,500,strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 days'),'OPEN'),
 ('O2','U4','OPEN_SPOT',NULL,'CTC','SECOND','2_PLUS_BUD',NULL,'[]',34,36,60,3,400,strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 days'),'OPEN'),
 ('O3','U6','OPEN_SPOT',NULL,'ORTHODOX','SECOND','1_PLUS_BUD',NULL,'["AV2","P312"]',55,62,60,6,150,strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 days'),'OPEN');
-- A 30-day-ahead order placed 10 days ago (pickup in 20 days) and accepted by Ramesh 5 days ago: both are eligible for emergency orders.
INSERT INTO factory_orders(order_id,buyer_id,order_lane,contract_id,tea_type,flush_season,required_shoot_cut,required_pruning_type,target_cultivars_json,active_benchmark_inr,base_rate_inr,flc_bonus_threshold_pct,flc_bonus_inr,target_kg,pickup_cutoff_utc,status,placed_at_utc,order_kind)
 VALUES ('O4','U4','OPEN_SPOT',NULL,'CTC','SECOND','2_PLUS_BUD',NULL,'[]',34,36,60,4,800,strftime('%Y-%m-%dT%H:%M:%fZ','now','+20 days'),'OPEN',strftime('%Y-%m-%dT%H:%M:%fZ','now','-10 days'),'ADVANCE_30D');
INSERT INTO order_acceptances VALUES ('AC1','O4','U1',NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now','-5 days'));

-- Active lot, plucking started 5h ago (7h of freshness left).
INSERT INTO harvest_lots VALUES
 ('LOT-7731','O1','P1','U1','U4','M1',NULL,120,6,strftime('%Y-%m-%dT%H:%M:%fZ','now','-5 hours'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+7 hours'),NULL,'{"l":"LOT-7731","p":"P1","k":120}','PLUCKING');

-- A graded lot whose factory says it has paid; the grower must confirm receipt.
INSERT INTO harvest_lots VALUES
 ('LOT-7702','O1','P1','U1','U4','M1',NULL,90,5,strftime('%Y-%m-%dT%H:%M:%fZ','now','-20 hours'),strftime('%Y-%m-%dT%H:%M:%fZ','now','-8 hours'),NULL,'{"l":"LOT-7702"}','GRADED');
INSERT INTO weighbridge_receipts(receipt_id,lot_id,buyer_id,seller_id,graded_at_utc,gross_kg,moisture_cut_pct,net_kg,flc_pct,damaged_leaf_pct,tray_photo_webp_ref,applied_rate_inr,total_payout_inr,dbt_upi_utr,payment_status,payment_claimed_at_utc)
 VALUES ('R-7702','LOT-7702','U4','U1',strftime('%Y-%m-%dT%H:%M:%fZ','now','-10 hours'),90,4,86.4,64,3,'seed-tray-7702',40,3456,'UTR4421907','PAID_CLAIMED',strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 hours'));

-- DEMO benchmark values only. Replace with the real figure from the Tea Board notice.
INSERT INTO benchmark_prices VALUES
 ('JALPAIGURI',strftime('%Y-%m','now'),34,'DEMO VALUE - replace with Tea Board notice','U3',strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('DARJEELING_HILLS',strftime('%Y-%m','now'),55,'DEMO VALUE - replace with Tea Board notice','U10',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
INSERT INTO shg_price_rules VALUES
 ('JPG-SHG-012','CTC',36,'U3',strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('DJG-SHG-004','ORTHODOX',60,'U10',strftime('%Y-%m-%dT%H:%M:%fZ','now'));

-- Demo distances (km from the hub to each factory), entered by the coordinator in real use.
INSERT INTO hub_distances VALUES ('JPG-SHG-012','U4',18,'U3',strftime('%Y-%m-%dT%H:%M:%fZ','now')),('JPG-SHG-012','U5',32,'U3',strftime('%Y-%m-%dT%H:%M:%fZ','now'));

-- Demo login: phone + PIN 1234 for every seed user (salted SHA-256: user_id:pin). Change PINs before real use.
UPDATE users SET pin_hash='4e400f5f2a9a9c7177cdd23b71f5730fe2c67aa43d9ad525ceaa3305276e89b8' WHERE user_id='U1';
UPDATE users SET pin_hash='4a776e0b0feb7cfd9c6d4c079383e607933f0796767651fbb03c2eeba1a3d25f' WHERE user_id='U2';
UPDATE users SET pin_hash='0ce9bcb13dbb7a51827a3072c7ee0507e8fde4ddf0a98a5db87120332115871b' WHERE user_id='U3';
UPDATE users SET pin_hash='71e2c256cda73db593787e22f801100cc824e88e12f5d71294cc05f91e2e8e64' WHERE user_id='U4';
UPDATE users SET pin_hash='9c544af61dfab49653a2f0f633eac3684490e868da8fc21e22be9a716bbbe41c' WHERE user_id='U5';
UPDATE users SET pin_hash='79452d465b99cfbeebff42a8d36eec6cb81aaa133201c704b0df4b64ee386125' WHERE user_id='U6';
UPDATE users SET pin_hash='7777a68c9cc3afadd2b59c2cbfec9972c8ac0cc7d80566c7c14ce067496e0865' WHERE user_id='U8';
UPDATE users SET pin_hash='771e2e42cad11349392b88b6650a8568870076d70d7e809af3cbe87d25c70377' WHERE user_id='U9';
UPDATE users SET pin_hash='b8fb1e3d4efd37a351cef2059bb24b53bb32f737a9ceedc77f610eafb853ce45' WHERE user_id='U10';
