# Order times, emergency orders and delivery log (added)

**Existing database?** Run once: `npx wrangler d1 execute cha-saathi-db --remote --file=migrate-order-times.sql`
(fresh installs just use `schema.sql` + `seed.sql`).

- **One date format everywhere:** `Sat 5 Dec 2026, 8:28 PM IST` (screens, WhatsApp texts, photo watermark). The sales-ledger CSV keeps its machine-readable column.
- **Order form:** date-time picker, 1 hour to 30 days ahead (the server rejects anything else). Each order stores the time it was placed.
- **Previews:** growers see "Expected pickup by ..."; factories see "Leaf should reach you by ..." (pickup + 4 h transit, `TRANSIT_H` in `src/index.ts`) and a "Your orders" list with placed time.
- **Auto-close:** expired orders disappear from lists immediately and are set to CLOSED by the 5-minute sweep; accepting an expired order is refused.
- **Advance order:** pickup more than 7 days ahead (`ADVANCE_MIN_DAYS`). My assumption, change it if you define "30 days ahead" differently.
- **Sell offers (emergency and normal):** see `README.md`, section "Sell offers and factory breakdown".
- **SHG delivery log:** Transport tab lists every open lot with "Pickup by" and "Reach factory by". Late lots (pickup overdue, or past the reach time) show a red banner on every coordinator screen with free WhatsApp buttons to the grower and the factory.
- **Limit:** a coordinator sees delay alerts when the app is open (it refreshes every 30 s). Nothing is pushed to a closed phone; that needs paid messaging or push setup.
