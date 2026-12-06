# Cha Saathi (চা সাথী)

One Cloudflare Worker (Hono) serves the PWA (`public/index.html`) and the REST API (`/api/*`), backed by D1 (SQLite). Free-tier friendly.
File layout: `src/index.ts`, `public/index.html`, `schema.sql`, `seed.sql`, `migrate.sql`, `wrangler.toml`.

## Run locally (Node 18+)
```bash
npm install
npx wrangler d1 create cha-saathi-db        # once; paste the database_id into wrangler.toml
npm run db:init:local
npm run dev                                 # http://localhost:8787
```
Deploy: `npx wrangler secret put AUTH_SECRET`, `npm run db:init:remote`, `npm run deploy`.
Already have a database? Run `npx wrangler d1 execute cha-saathi-db --remote --file=migrate.sql` instead of re-initialising.
Automatic watchdog: `wrangler.toml` now has `[triggers] crons = ["*/5 * * * *"]`. The cron calls `sweep()` directly (no login). `sweep()` creates the emergency alerts and also runs PHI expiry, order auto-close and the 48 h payment escalation.
Already have a database? Run `npx wrangler d1 execute cha-saathi-db --remote --file=migrate-no-failsafe.sql` once (see "No failsafe" below).
Already have a database? Run `npx wrangler d1 execute cha-saathi-db --remote --file=migrate-drivers-out.sql` once (see "Drivers are out" below).
Already have a database? Run `npx wrangler d1 execute cha-saathi-db --remote --file=migrate-sell-offers.sql` once (see "Sell offers and factory breakdown" below), then `migrate-offer-reductions.sql` once.

## Prices (nothing is hardcoded)
- **Benchmark:** the SHG coordinator types the monthly benchmark from the Tea Board notice (`POST /api/benchmark`, with a note such as the notice number or date). Every screen shows when it was last updated, and flags it if older than 45 days. Until it is entered, factories cannot post orders. The seed contains DEMO values only.
- **SHG minimum price:** the coordinator sets the SHG's own minimum per tea type (`POST /api/shg-price`). The server refuses a value below the benchmark.
- **Floor check (blocked, not just warned):** `POST /api/orders` returns 409 `BELOW_MBP` for an offer under the benchmark, and the factory's Post button stays disabled. A grower cannot commit a lot to an order below `max(SHG minimum, benchmark)` (`BELOW_MIN_PRICE`); such orders show "Below minimum" with no start button. At grading the applied rate is never below the benchmark.
- **No bidding / no lowest-bidder:** orders are posted at a fixed price. Incoming lots are ranked by freshness first (lots under 4 h left stay on top), then quality (average FLC of the grower's last 5 receipts with that factory), reliability (share of the grower's last 10 lots that were graded rather than rejected) and distance (km from the hub, entered by the coordinator with `POST /api/hub-distance`). Price is never part of the ranking (`GET /api/queue/:buyerId`, field `rank_score`).

## Payment: two-sided, with a record
1. Factory enters the UTR and marks **paid** (`POST /api/receipts/:id/pay`). The grower gets a free WhatsApp link (`wa.me`) to tell them.
2. Grower taps **Received** or **Not received** (`POST /api/receipts/:id/confirm`).
3. "Not received", or no reply within 48 hours, moves the receipt to **DISPUTED** and it appears on the SHG coordinator's first tab (`GET /api/payments/disputed`) with `wa.me` links to both sides. The coordinator settles it (`POST /api/receipts/:id/resolve`), but only for growers in their own SHG cluster.
4. Either side can add a **dispute note** at any time before confirmation (`POST /api/receipts/:id/dispute`). There are no breach penalties and no rating system any more.
The receipt itself (gross/net kg, FLC, rate, total, UTR, claim/confirm times, note) is the payment record.

## Drivers are out: the SHG coordinator gives the delivery status
There are no driver accounts, no driver screen and no driver details. The SHG coordinator updates each trip on the **Transport** tab:
1. **Scan** adds a lot to the trip (optional vehicle number, typed by the coordinator).
2. **Depart hub** (`POST /api/manifests/open/depart`): growers see "Truck left hub at HH:MM". Before that: "At hub, waiting for truck".
3. **Reached factory** (`POST /api/manifests/open/arrive`): growers and the factory see "Reached factory at HH:MM". This also stops the emergency alerts for those lots.
Each step gives the coordinator a free `wa.me` button per grower. A coordinator can only act on their own trips and only add lots from their own SHG cluster. The coordinator's screen lists the lots of their own cluster.
Existing database: run `migrate-drivers-out.sql` once. It deletes any DRIVER users, drops `driver_name` and `driver_phone` from `vehicle_manifests` (cannot be undone) and creates `delivery_alerts`.

## Emergency alerts (every hour after 9 hours)
- Clock: hours since plucking started (`pluck_start_utc`). Constants `DELIVERY_LIMIT_H = 9` and `ALERT_STOP_H = 24` are at the top of the trip section in `src/index.ts`.
- Every 5 minutes `sweep()` looks at lots that are not graded or rejected and not marked "Reached factory". Once a lot is 9 h old it gets one row in `delivery_alerts` per whole hour: 9 h, 10 h, 11 h ... up to 24 h. A repeat sweep cannot create a duplicate (UNIQUE lot + hour).
- Alerts stop as soon as the coordinator taps **Reached factory** (or the lot is graded or rejected).
- Where it shows: a red banner at the top of every tab for the SHG coordinator (with WhatsApp buttons to grower and factory), the grower and the factory (`GET /api/alerts`). It refreshes every 30 seconds while the app is open.
- Not included: SMS, WhatsApp or phone push notifications. Those need a paid service. If nobody has the app open, the alert waits in the banner.
- If the cron is off, no alerts are created, and an hour that was missed is not back-filled.

## Sell offers and factory breakdown
Growers post **sell offers** (kg, price, delivery time 1 to 12 h ahead) on the Orders tab, "Sell offers" button. Factories see them on their first tab and accept one (`/api/emergency`, `/api/emergency/:id/accept`). Accepting creates an EMERGENCY order at the grower's asking price and a lot, so transport, alerts, grading and payment work as usual.
Same rules for both kinds: the plot must not be locked, the PHI period must be over, an active MRL pass is needed, and the asking price must be at or above `max(SHG minimum, benchmark)` (`BELOW_MIN_PRICE`). The factory side refuses a price below the benchmark.
- **Emergency offer:** any grower can post it and any factory can accept it, whether or not they take part in 30-day-ahead (monthly) orders. This is the new part.
- **Normal offer:** still needs the old condition on both sides: a 30-day-ahead order accepted (grower) or placed (factory) in the last 90 days. If you want normal offers open to everyone too, remove the `STANDARD` check in the two handlers.
- **Factory breakdown:** the factory owner taps **Report factory breakdown** (queue tab), or an SHG coordinator taps **Factory down** on a lot (Transport tab). `POST /api/factory-breakdown` immediately lists every unfinished lot of that factory (for a coordinator: that factory's lots in their own SHG) as an EMERGENCY offer:
  - price = the lot's order price, raised to the SHG minimum/benchmark if that went up;
  - deliver-by = the lot's 12 h freshness deadline; lots already past it, on a locked plot or already listed are skipped (the reply says why);
  - the grower gets a free `wa.me` message link; the broken factory cannot accept its own lots.
  When another factory accepts, the lot moves to it (new order, new price). If the leaf had already reached the broken factory, it is detached from that trip so the coordinator can add it to a new one with Scan. If nobody accepts before the deadline the offer expires and the usual hourly delivery alerts continue.
- **Accepting an offer (factory's choice):** Accept opens a screen with the offer, the delivery time the grower set ("Leaf should reach you by") and the question "Reduce one of your earlier buy orders by this quantity?" with three options: **don't reduce any order**, **reduce one order**, or **split across orders**. Only the factory's own open orders of the same tea type that have not expired are listed, each with its target, the kg growers already committed, and how much can be reduced. Rules (`GET /api/emergency/:id/reduction-options`, `POST /api/emergency/:id/accept` with `reduce: [{order_id, kg}]`):
  - an order can never be reduced below what growers already committed to it;
  - the total reduction cannot exceed the offer's kg;
  - an order reduced to zero is closed;
  - the sale and the reductions are saved together, and each reduction is logged in `offer_reductions` (before kg, after kg);
  - with no matching order the screen just says so and the factory can still accept.
  After accepting, the factory sees the result, and its queue card for that lot keeps showing the expected delivery time and any reduced orders.
- Offers stay listed until their deliver-by time whether or not anyone accepts; they then expire on their own.
- Existing database: run `migrate-sell-offers.sql` once (existing offers become EMERGENCY), then `migrate-offer-reductions.sql`.

## No failsafe (backups and rerouting are removed)
There are no backup growers, no backup factories and no automatic rerouting after 8 hours. The one breakdown feature is the report described under "Sell offers and factory breakdown": it only lists the leaf for sale, and another factory still has to accept it. If a lot is late, the coordinator, grower and factory see the hourly emergency alert (9 h onwards) and the coordinator decides what to do by WhatsApp or phone. Locking a plot after a banned chemical or a failed audit still exists as a compliance rule, but it no longer triggers any replacement. Existing database: run `migrate-no-failsafe.sql` once (drops the `contract_backups` and `failover_events` tables and resets any old backup statuses).

## Garden screen cards (real data, in the app's language)
- **Contract card:** shows the grower's own contract from the server: type ("ফ্লাশ ত্রৈমাসিক চুক্তি" or "মাসিক (৩০ দিন) চুক্তি"), status ("চালু"), the factory and the start and end dates. A grower with no contract sees "এখনও কোনো চুক্তি নেই".
- **MRL Green Pass card ("MRL সবুজ পাস"):** shows the SHG's latest lab pass: status ("বৈধ"), lab report number, cost per grower (total ÷ members) and the valid-until date.

## Grower QR card
Optional field "Tea Board QR card number" on the grower's screen. It is self-reported and is never verified, so the app shows only a "self-reported" tag, never a "registered" badge.

## Exports
`GET /api/export/sales-ledger.csv` (the "sales ledger CSV" button) and `GET /api/export/audit-pack` (an evidence summary, not an official Tea Board format).

## Login and security
Sign in with phone + PIN (seed PIN `1234`). Identity comes from the signed token, never the request body. Set a real secret before deploying: `npx wrangler secret put AUTH_SECRET`. Not done: login rate-limiting, OTP.
Seed users: U1 Ramesh Roy (grower), U3 Sunita Barman (SHG), U4 Dooars Valley BLF.

## Notes
- Photos are stored in D1 (max ~150 KB each). Move to R2 later if you outgrow the free tier.
- `sw.js`, the manifest and icons are not part of this update; keep your existing copies in `public/`.
- Known leftovers not changed in this update: a development fallback for `AUTH_SECRET`, open CORS, spray logging limited to growers, an unlisted/mistyped chemical locks the plot, and several demo-data screens (garden header details, MRL card, audits, manifests) that still use fixed demo values.
