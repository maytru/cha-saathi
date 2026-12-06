import { Hono } from 'hono'
import { cors } from 'hono/cors'

type Env = { DB: D1Database; ASSETS: Fetcher; AUTH_SECRET?: string; ADMIN_PHONE?: string; ADMIN_PIN?: string }
type Who = { id: string; role: string }
const app = new Hono<{ Bindings: Env; Variables: { user: Who } }>()
app.use('/api/*', cors())
app.onError((e, c) => c.json({ error: e.message }, /UNIQUE|CONSTRAINT|FOREIGN/i.test(e.message) ? 409 : 500))

/* ---------- Auth: phone + PIN -> HMAC-signed token (Bearer header or cs cookie) ---------- */
const enc = new TextEncoder()
const b64u = (s: string | ArrayBuffer) => (typeof s === 'string' ? btoa(s) : btoa(String.fromCharCode(...new Uint8Array(s)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const secretOf = (env: Env) => env.AUTH_SECRET ?? 'dev-only-secret-change-me'
async function hmac(secret: string, data: string) {
  const k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return b64u(await crypto.subtle.sign('HMAC', k, enc.encode(data)))
}
const sha = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))].map((x) => x.toString(16).padStart(2, '0')).join('')
async function readToken(tok: string, env: Env): Promise<Who | null> {
  const [p, sig] = tok.split('.')
  if (!p || !sig || (await hmac(secretOf(env), p)) !== sig) return null
  try { const d = JSON.parse(atob(p.replace(/-/g, '+').replace(/_/g, '/'))); return d.e > Date.now() ? { id: d.u, role: d.r } : null } catch { return null }
}
const RULES: [RegExp, string[]][] = [
  [/^\/api\/spray$/, ['SELLER']], [/^\/api\/emergency$/, ['SELLER']], [/^\/api\/emergency\/.+\/accept$/, ['BUYER']], [/^\/api\/factory-breakdown$/, ['BUYER', 'SHG_COORD']], [/^\/api\/lots$/, ['SELLER']],
  [/^\/api\/(audits|passports\/.+|mrl-passes|manifests\/.+\/scan)$/, ['SHG_COORD']],
  [/^\/api\/mrl-passes\/.+\/verify$/, ['BUYER']], [/^\/api\/(contracts|orders|receipts)$/, ['BUYER']], [/^\/api\/receipts\/.+\/pay$/, ['BUYER']], [/^\/api\/receipts\/.+\/confirm$/, ['SELLER']], [/^\/api\/receipts\/.+\/resolve$/, ['SHG_COORD']], [/^\/api\/(benchmark|shg-price|hub-distance)$/, ['SHG_COORD']],
  [/^\/api\/manifests\/.+\/(depart|arrive)$/, ['SHG_COORD']],
  [/^\/api\/sweep$/, ['SHG_COORD', 'BUYER']],
  [/^\/api\/approvals\/.+\/(approve|reject)$/, ['ADMIN', 'SHG_COORD']],
]
app.use('/api/*', async (c, next) => {
  const path = c.req.path
  if (path === '/api/health' || path === '/api/login' || path === '/api/signup' || path === '/api/logout') return next()
  const tok = c.req.header('authorization')?.replace(/^Bearer /, '') ?? c.req.header('cookie')?.match(/(?:^|; )cs=([^;]+)/)?.[1] ?? ''
  const u = tok ? await readToken(tok, c.env) : null
  if (!u) return c.json({ error: 'login required' }, 401)
  if (c.req.method === 'POST' && RULES.some(([re, roles]) => re.test(path) && !roles.includes(u.role))) return c.json({ error: `role ${u.role} not allowed` }, 403)
  c.set('user', u)
  return next()
})
async function issue(c: any, id: string, role: string, user: object) {
  const p = b64u(JSON.stringify({ u: id, r: role, e: Date.now() + 30 * 864e5 }))
  const token = `${p}.${await hmac(secretOf(c.env), p)}`
  c.header('Set-Cookie', `cs=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${30 * 86400}`)
  return c.json({ token, user })
}
const cleanPhone = (v: any) => { const p = String(v ?? '').replace(/[\s-]/g, ''); return /^[6-9]\d{9}$/.test(p) ? '+91' + p : p }
const WHO_APPROVES: Record<string, string> = { SHG_COORD: 'the admin', SELLER: 'an SHG coordinator', BUYER: 'an SHG coordinator' }
app.post('/api/login', async (c) => {
  const b: any = await c.req.json().catch(() => ({}))
  const phone = cleanPhone(b.phone)
  // The admin is not a database user: phone + PIN come from the ADMIN_PHONE / ADMIN_PIN secrets.
  if (c.env.ADMIN_PHONE && c.env.ADMIN_PIN && phone === cleanPhone(c.env.ADMIN_PHONE)) {
    if ((await sha(String(b.pin ?? ''))) !== (await sha(c.env.ADMIN_PIN))) return c.json({ error: 'wrong phone or PIN' }, 401)
    return issue(c, 'ADMIN', 'ADMIN', { user_id: 'ADMIN', role: 'ADMIN', full_name: 'Admin', preferred_lang: 'en', shg_cluster_id: null })
  }
  const u = await c.env.DB.prepare(`SELECT * FROM users WHERE phone=?`).bind(phone).first<any>()
  if (!u || !u.pin_hash || (await sha(`${u.user_id}:${b.pin}`)) !== u.pin_hash) return c.json({ error: 'wrong phone or PIN' }, 401)
  if (u.approval_status === 'PENDING') return c.json({ error: `Your account is waiting for approval by ${WHO_APPROVES[u.role] ?? 'a coordinator'}. Please try again later.`, code: 'PENDING' }, 403)
  if (u.approval_status === 'REJECTED') return c.json({ error: 'Your sign-up was not approved. You can sign up again with correct details.', code: 'REJECTED' }, 403)
  return issue(c, u.user_id, u.role, { user_id: u.user_id, role: u.role, full_name: u.full_name, preferred_lang: u.preferred_lang, shg_cluster_id: u.shg_cluster_id })
})
// Create account (no OTP). The phone number is NOT verified; the account stays PENDING until approved:
// SHG coordinators by the admin, growers and factories by a coordinator.
app.post('/api/signup', async (c) => {
  const b: any = await c.req.json().catch(() => ({}))
  const phone = cleanPhone(b.phone), name = String(b.full_name ?? '').trim().replace(/\s+/g, ' ')
  if (name.length < 2 || name.length > 60) return err(c, 'Enter your name (2–60 characters)')
  if (!/^\+91[6-9]\d{9}$/.test(phone)) return err(c, 'Enter a valid 10-digit Indian mobile number')
  if (!/^\d{4,8}$/.test(String(b.pin ?? ''))) return err(c, 'PIN must be 4–8 digits')
  if (!['SELLER', 'SHG_COORD', 'BUYER'].includes(b.role)) return err(c, 'Choose what you are: grower, SHG coordinator or factory owner')
  if (c.env.ADMIN_PHONE && phone === cleanPhone(c.env.ADMIN_PHONE)) return err(c, 'This phone number is reserved', 409)
  const lang = ['bn', 'en', 'ne'].includes(b.preferred_lang) ? b.preferred_lang : 'bn'
  const ex = await c.env.DB.prepare(`SELECT user_id, approval_status FROM users WHERE phone=?`).bind(phone).first<any>()
  let id: string
  if (ex && ex.approval_status === 'REJECTED') id = ex.user_id // a rejected person may apply again with corrected details
  else if (ex) return err(c, ex.approval_status === 'PENDING' ? 'You already signed up with this number. It is waiting for approval.' : 'This phone number already has an account. Please log in.', 409)
  else id = uid('U')
  const ph = await sha(`${id}:${b.pin}`)
  if (ex) await c.env.DB.prepare(`UPDATE users SET role=?, full_name=?, pin_hash=?, preferred_lang=?, approval_status='PENDING', approved_by=NULL, approved_at_utc=NULL WHERE user_id=?`).bind(b.role, name, ph, lang, id).run()
  else await c.env.DB.prepare(`INSERT INTO users(user_id,role,full_name,phone,preferred_lang,district,pin_hash,approval_status) VALUES (?,?,?,?,?,'JALPAIGURI',?,'PENDING')`).bind(id, b.role, name, phone, lang, ph).run()
  return c.json({ ok: true, status: 'PENDING', approver: WHO_APPROVES[b.role], message: `Account created. It is waiting for approval by ${WHO_APPROVES[b.role]}. You can log in once it is approved.` }, 201)
})
// Pending sign-ups the caller may decide: admin -> coordinators; coordinator -> growers and factories.
const APPROVABLE: Record<string, string[]> = { ADMIN: ['SHG_COORD'], SHG_COORD: ['SELLER', 'BUYER'] }
app.get('/api/approvals', async (c) => {
  const roles = APPROVABLE[c.get('user').role]
  if (!roles) return err(c, 'not allowed', 403)
  const r = await c.env.DB.prepare(`SELECT user_id, role, full_name, phone, created_at_utc FROM users WHERE approval_status='PENDING' AND role IN (${roles.map(() => '?').join(',')}) ORDER BY created_at_utc`).bind(...roles).all()
  return c.json({ pending: r.results })
})
async function decide(c: any, approve: boolean) {
  const me = c.get('user'), db = c.env.DB, target = await db.prepare(`SELECT * FROM users WHERE user_id=?`).bind(c.req.param('id')).first<any>()
  if (!target) return err(c, 'user not found', 404)
  if (!(APPROVABLE[me.role] ?? []).includes(target.role)) return err(c, `A ${me.role === 'ADMIN' ? 'coordinator' : 'grower or factory'} sign-up can only be decided by ${WHO_APPROVES[target.role]}`, 403)
  if (target.approval_status !== 'PENDING') return err(c, `Already ${target.approval_status.toLowerCase()}`, 409)
  let cluster: string | null = target.shg_cluster_id
  if (approve && target.role === 'SHG_COORD') cluster = 'SHG-' + target.user_id.slice(-6).toUpperCase() // each new coordinator starts a new SHG cluster
  if (approve && target.role === 'SELLER') { // a grower joins the approving coordinator's cluster
    const co = await db.prepare(`SELECT shg_cluster_id FROM users WHERE user_id=?`).bind(me.id).first<any>()
    cluster = co?.shg_cluster_id ?? null
  }
  await db.prepare(`UPDATE users SET approval_status=?, approved_by=?, approved_at_utc=?, shg_cluster_id=? WHERE user_id=? AND approval_status='PENDING'`).bind(approve ? 'APPROVED' : 'REJECTED', me.id, nowIso(), cluster, target.user_id).run()
  return c.json({ ok: true, user_id: target.user_id, status: approve ? 'APPROVED' : 'REJECTED' })
}
app.post('/api/approvals/:id/approve', (c) => decide(c, true))
app.post('/api/approvals/:id/reject', (c) => decide(c, false))
app.post('/api/logout', (c) => { c.header('Set-Cookie', 'cs=; Path=/; Max-Age=0'); return c.json({ ok: true }) })
app.post('/api/users/pin', async (c) => {
  const b = await body(c)
  if (!/^\d{4,8}$/.test(String(b.pin))) return err(c, 'PIN must be 4–8 digits')
  const id = c.get('user').id
  await c.env.DB.prepare(`UPDATE users SET pin_hash=? WHERE user_id=?`).bind(await sha(`${id}:${b.pin}`), id).run()
  return c.json({ ok: true })
})
app.post('/api/photos', async (c) => {
  const b = await body(c)
  if (typeof b.data_url !== 'string' || !b.data_url.startsWith('data:image/') || b.data_url.length > 200000) return err(c, 'photo missing or over ~150 KB', 413)
  const id = uid('PH')
  await c.env.DB.prepare(`INSERT INTO photos VALUES (?,?,?,?)`).bind(id, c.get('user').id, b.data_url, nowIso()).run()
  return c.json({ ok: true, ref: id })
})
app.get('/api/photos/:id', async (c) => {
  const p = await c.env.DB.prepare(`SELECT data_url FROM photos WHERE photo_id=?`).bind(c.req.param('id')).first<any>()
  if (!p) return err(c, 'not found', 404)
  const [h, d] = p.data_url.split(',')
  return new Response(Uint8Array.from(atob(d), (x) => x.charCodeAt(0)), { headers: { 'content-type': /data:([^;]+)/.exec(h)?.[1] ?? 'image/webp', 'cache-control': 'private, max-age=86400' } })
})
// Emergency alerts: a lot that has not reached the factory DELIVERY_LIMIT_H hours after plucking started gets one alert per whole hour
// (9 h, 10 h, 11 h ...) until the SHG coordinator marks it reached (or it is graded/rejected). ALERT_STOP_H stops very old lots from alerting forever.
const DELIVERY_LIMIT_H = 9
const ALERT_STOP_H = 24

// 'open' = the coordinator's current trip (STAGING or IN_TRANSIT). Adding the first lot
// starts a new trip. A coordinator can only act on their own trips. Nothing about a driver is stored.
async function resolveManifest(c: any, id: string, lotId?: string, b: any = {}, forArrival = false): Promise<string | null> {
  const u = c.get('user'), db = c.env.DB
  if (id !== 'open') {
    const own = await db.prepare(`SELECT manifest_id FROM vehicle_manifests WHERE manifest_id=? AND coordinator_id=?`).bind(id, u.id).first()
    return own ? (own as any).manifest_id : null
  }
  const sts = ['STAGING', 'IN_TRANSIT']  // (forArrival kept for callers; no special trip states exist any more)
  void forArrival
  const m = await db.prepare(`SELECT manifest_id FROM vehicle_manifests WHERE coordinator_id=? AND status IN (${sts.map(() => '?').join(',')}) ORDER BY rowid DESC LIMIT 1`).bind(u.id, ...sts).first()
  if (m) return (m as any).manifest_id
  if (!lotId) return null
  const me = await db.prepare(`SELECT shg_cluster_id FROM users WHERE user_id=?`).bind(u.id).first<any>()
  const lot = await db.prepare(`SELECT l.active_buyer_id FROM harvest_lots l JOIN users s ON s.user_id=l.seller_id WHERE l.lot_id=? AND s.shg_cluster_id=?`).bind(lotId, me?.shg_cluster_id ?? '').first<any>()
  if (!lot) return null
  const nid = uid('MF')
  await db.prepare(`INSERT INTO vehicle_manifests(manifest_id,shg_cluster_id,coordinator_id,vehicle_no,target_buyer_id,manifest_qr_payload) VALUES (?,?,?,?,?,?)`)
    .bind(nid, me?.shg_cluster_id ?? '', u.id, String(b.vehicle_no ?? '').trim().slice(0, 15).toUpperCase(), lot.active_buyer_id, JSON.stringify({ m: nid })).run()
  return nid
}
const NO_TRIP = (c: any) => err(c, 'No open trip yet: add a lot to the trip first', 409, { code: 'NO_OPEN_TRIP' })

const nowIso = () => new Date().toISOString()
// One date format everywhere: "Sat 5 Dec 2026, 8:28 PM IST"
const fdt = (x: string | number | Date) => {
  const p: Record<string, string> = {}
  for (const q of new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).formatToParts(new Date(x))) p[q.type] = q.value
  return `${p.weekday} ${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute} ${String(p.dayPeriod).toUpperCase()} IST`
}
const plusH = (h: number, from: Date = new Date()) => new Date(from.getTime() + h * 3600e3).toISOString()
const uid = (p: string) => `${p}-${crypto.randomUUID().slice(0, 8)}`
const err = (c: any, m: string, s: number = 400, extra: object = {}) => c.json({ error: m, ...extra }, s)
const body = async (c: any): Promise<any> => {
  const b = (await c.req.json().catch(() => ({}))) ?? {}, u = c.get('user')
  if (u) { // identity always comes from the token, never from the request body
    if (u.role === 'SELLER') b.seller_id = u.id
    if (u.role === 'BUYER') { b.buyer_id = u.id; b.primary_buyer_id = u.id }
    if (u.role === 'SHG_COORD') b.uploaded_by_shg_id = b.coordinator_id = b.inspector_id = b.shg_id = u.id
  }
  return b
}
const esc = (v: any) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s }

/* ---------- Plot lock (compliance only) ----------
   There are no backup growers or factories and no automatic rerouting: if a plot is locked or a lot is late, people are alerted and the coordinator decides. */
async function lockPlot(db: D1Database, plotId: string, reason: 'BANNED_CHEMICAL' | 'LAW_AUDIT_FAIL') {
  await db.prepare(`UPDATE plots SET compliance_status='LOCKED', banned_chemical_lock=CASE WHEN ?='BANNED_CHEMICAL' THEN 1 ELSE banned_chemical_lock END WHERE plot_id=?`).bind(reason, plotId).run()
  await db.prepare(`UPDATE mrl_pass_plots SET plot_pass_status='SUSPENDED_PHI' WHERE plot_id=?`).bind(plotId).run()
}

/* ---------- Order times, emergency offers, SHG delivery schedule ---------- */
const TRANSIT_H = 4            // assumed hub-to-factory transit; "leaf should reach you by" = pickup + this
const ADVANCE_MIN_DAYS = 7     // an order whose pickup is more than this many days away counts as a "30-day-ahead" order
const ELIGIBILITY_DAYS = 90    // emergency orders need a 30-day-ahead order accepted/placed within this window
const EMERGENCY_MAX_H = 12
const reachBy = (o: any) => (o.order_kind === 'EMERGENCY' ? o.pickup_cutoff_utc : plusH(TRANSIT_H, new Date(o.pickup_cutoff_utc)))
const seasonNow = () => { const m = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', month: 'numeric' }).format(new Date())); return m <= 4 && m >= 3 ? 'FIRST' : m <= 6 && m >= 5 ? 'SECOND' : m >= 7 && m <= 9 ? 'MONSOON' : 'AUTUMN' }

async function advanceEligible(db: D1Database, u: Who) {
  const since = plusH(-24 * ELIGIBILITY_DAYS)
  const q = u.role === 'BUYER'
    ? db.prepare(`SELECT 1 FROM factory_orders WHERE buyer_id=? AND order_kind='ADVANCE_30D' AND placed_at_utc>=? LIMIT 1`)
    : db.prepare(`SELECT 1 FROM order_acceptances a JOIN factory_orders o ON o.order_id=a.order_id WHERE a.seller_id=? AND o.order_kind='ADVANCE_30D' AND a.accepted_at_utc>=? LIMIT 1`)
  return !!(await q.bind(u.id, since).first())
}
async function plotReady(db: D1Database, plotId: string, sellerId: string, t: string): Promise<any> {
  const p = await db.prepare(`SELECT * FROM plots WHERE plot_id=? AND seller_id=?`).bind(plotId, sellerId).first<any>()
  if (!p) return { error: 'plot not found', code: 'NO_PLOT' }
  if (p.compliance_status === 'LOCKED' || p.banned_chemical_lock) return { error: 'Plot is locked', code: 'PLOT_LOCKED' }
  if (p.phi_unlock_utc && p.phi_unlock_utc > t) return { error: 'PHI period still running', code: 'PHI_ACTIVE' }
  const mrl = await db.prepare(`SELECT m.mrl_pass_id FROM mrl_pass_plots mp JOIN mrl_passes m ON m.mrl_pass_id=mp.mrl_pass_id WHERE mp.plot_id=? AND mp.plot_pass_status='ACTIVE' AND m.status='VALID' AND m.valid_until_utc>? LIMIT 1`).bind(plotId, t).first<any>()
  return mrl ? { mrl_pass_id: mrl.mrl_pass_id } : { error: 'No active valid MRL pass for this plot', code: 'MRL_MISSING' }
}

// Sell offers posted by growers. Two kinds:
//  - EMERGENCY: any grower can post and any factory can accept (no 30-day-ahead order needed). Also created automatically when a factory reports a breakdown.
//  - STANDARD: same price/plot rules, but both sides need a 30-day-ahead order from the last ELIGIBILITY_DAYS days (the old rule).
app.get('/api/emergency', async (c) => {
  const db = c.env.DB, u = c.get('user')
  if (u.role !== 'SELLER' && u.role !== 'BUYER') return c.json({ eligible: false, offers: [] })
  const eligible = await advanceEligible(db, u)
  const offers = u.role === 'SELLER'
    ? (await db.prepare(`SELECT * FROM emergency_offers WHERE seller_id=? ORDER BY placed_at_utc DESC LIMIT 20`).bind(u.id).all()).results
    : (await db.prepare(`SELECT e.offer_id, e.offer_kind, e.reason, e.tea_type, e.kg, e.ask_rate_inr, e.placed_at_utc, e.deliver_by_utc, s.full_name AS seller_name
        FROM emergency_offers e JOIN users s ON s.user_id=e.seller_id LEFT JOIN harvest_lots sl ON sl.lot_id=e.source_lot_id
        WHERE e.status='OPEN' AND e.deliver_by_utc>? AND (e.offer_kind='EMERGENCY' OR ?) AND COALESCE(sl.active_buyer_id,'')<>?
        ORDER BY CASE e.offer_kind WHEN 'EMERGENCY' THEN 0 ELSE 1 END, e.deliver_by_utc`).bind(nowIso(), eligible ? 1 : 0, u.id).all()).results
  let accepted: any[] = []
  if (u.role === 'BUYER') {
    accepted = (await db.prepare(`SELECT offer_id, lot_id, kg, deliver_by_utc, accepted_at_utc FROM emergency_offers WHERE accepted_by=? AND status='ACCEPTED' ORDER BY accepted_at_utc DESC LIMIT 20`).bind(u.id).all<any>()).results
    for (const a of accepted) a.reductions = (await db.prepare(`SELECT order_id, kg, before_kg, after_kg, closed FROM offer_reductions WHERE offer_id=? ORDER BY rowid`).bind(a.offer_id).all()).results
  }
  return c.json({ eligible, window_days: ELIGIBILITY_DAYS, offers, accepted })
})

// Lowest price a grower may ask: the larger of the SHG minimum for the tea type and the district benchmark.
async function sellFloor(db: D1Database, clusterId: string | null, district: string | null, teaType: string) {
  const rule = clusterId ? await db.prepare(`SELECT min_price_inr FROM shg_price_rules WHERE shg_cluster_id=? AND tea_type=?`).bind(clusterId, teaType).first<any>() : null
  const bm = await latestMbp(db, district ?? undefined)
  return Math.max(rule?.min_price_inr ?? 0, bm?.mbp_inr ?? 0)
}

app.post('/api/emergency', async (c) => {
  const db = c.env.DB, b = await body(c), u = c.get('user'), t = nowIso(), by = Date.parse(b.deliver_by_utc)
  const kind = b.kind === 'STANDARD' ? 'STANDARD' : 'EMERGENCY'
  if (kind === 'STANDARD' && !(await advanceEligible(db, u))) return err(c, `Normal sell offers need a 30-day-ahead order you accepted in the last ${ELIGIBILITY_DAYS} days. Emergency offers do not.`, 403, { code: 'NOT_ELIGIBLE' })
  if (!(by >= Date.now() + 3600e3 && by <= Date.now() + EMERGENCY_MAX_H * 3600e3)) return err(c, 'Delivery time must be between 1 and 12 hours from now', 400, { code: 'DELIVERY_WINDOW' })
  if (!(b.kg > 0) || !(b.ask_rate_inr > 0) || !b.tea_type || !b.plot_id) return err(c, 'plot_id, tea_type, kg and ask_rate_inr required')
  const ready = await plotReady(db, b.plot_id, b.seller_id, t)
  if (ready.error) return err(c, ready.error, 409, { code: ready.code })
  const owner = await db.prepare(`SELECT shg_cluster_id, district FROM users WHERE user_id=?`).bind(b.seller_id).first<any>()
  const effMin = await sellFloor(db, owner?.shg_cluster_id ?? null, owner?.district ?? null, b.tea_type)
  if (b.ask_rate_inr < effMin) return err(c, `Asking price is below your SHG minimum/benchmark ₹${effMin}/kg`, 409, { code: 'BELOW_MIN_PRICE', min_inr: effMin })
  const id = uid('EM')
  await db.prepare(`INSERT INTO emergency_offers(offer_id,seller_id,plot_id,tea_type,kg,ask_rate_inr,placed_at_utc,deliver_by_utc,offer_kind) VALUES (?,?,?,?,?,?,?,?,?)`).bind(id, b.seller_id, b.plot_id, b.tea_type, b.kg, b.ask_rate_inr, t, new Date(by).toISOString(), kind).run()
  return c.json({ ok: true, offer_id: id, offer_kind: kind, placed_at_utc: t, deliver_by_utc: new Date(by).toISOString() })
})

// The order that records the sale to the accepting factory (price = the grower's asking price, never below the benchmark).
const offerOrderStmt = (db: D1Database, oid: string, buyerId: string, e: any, mbp: number, t: string) =>
  db.prepare(`INSERT INTO factory_orders(order_id,buyer_id,order_lane,contract_id,tea_type,flush_season,required_shoot_cut,required_pruning_type,target_cultivars_json,active_benchmark_inr,base_rate_inr,flc_bonus_threshold_pct,flc_bonus_inr,target_kg,pickup_cutoff_utc,status,placed_at_utc,order_kind) VALUES (?,?,'OPEN_SPOT',NULL,?,?,'2_PLUS_BUD',NULL,'[]',?,?,60,0,?,?,'FILLED',?,'EMERGENCY')`)
    .bind(oid, buyerId, e.tea_type, seasonNow(), mbp, e.ask_rate_inr, e.kg, e.deliver_by_utc, t)

// The factory's own earlier buy orders that a sell offer of this tea type could reduce: open, not expired, not an emergency order,
// and never below what growers have already committed to them.
async function reducibleOrders(db: D1Database, buyerId: string, teaType: string, t: string) {
  const rs = await db.prepare(`SELECT o.order_id, o.tea_type, o.pickup_cutoff_utc, o.target_kg,
      COALESCE((SELECT SUM(l.committed_kg) FROM harvest_lots l WHERE l.order_id=o.order_id AND l.status<>'REJECTED'),0) AS committed_kg
    FROM factory_orders o WHERE o.buyer_id=? AND o.tea_type=? AND o.status='OPEN' AND o.order_kind<>'EMERGENCY' AND o.pickup_cutoff_utc>? ORDER BY o.pickup_cutoff_utc`).bind(buyerId, teaType, t).all<any>()
  return rs.results.map((o) => ({ ...o, max_reduce_kg: Math.max(0, +(o.target_kg - o.committed_kg).toFixed(2)) })).filter((o) => o.max_reduce_kg > 0)
}

// Step 1 of accepting: the offer (with the delivery time the grower set) and the orders the factory may reduce.
app.get('/api/emergency/:id/reduction-options', async (c) => {
  const db = c.env.DB, u = c.get('user'), t = nowIso()
  if (u.role !== 'BUYER') return err(c, 'Only factories can accept offers', 403)
  const e = await db.prepare(`SELECT e.offer_id, e.offer_kind, e.reason, e.tea_type, e.kg, e.ask_rate_inr, e.placed_at_utc, e.deliver_by_utc, s.full_name AS seller_name FROM emergency_offers e JOIN users s ON s.user_id=e.seller_id WHERE e.offer_id=? AND e.status='OPEN' AND e.deliver_by_utc>?`).bind(c.req.param('id'), t).first<any>()
  if (!e) return err(c, 'Offer is gone or expired', 409, { code: 'OFFER_GONE' })
  if (e.offer_kind === 'STANDARD' && !(await advanceEligible(db, u))) return err(c, 'Normal sell offers need a 30-day-ahead order from you in the last 90 days', 403, { code: 'NOT_ELIGIBLE' })
  return c.json({ offer: e, orders: await reducibleOrders(db, u.id, e.tea_type, t) })
})

app.post('/api/emergency/:id/accept', async (c) => {
  const db = c.env.DB, u = c.get('user'), b = await body(c), t = nowIso()
  const e = await db.prepare(`SELECT * FROM emergency_offers WHERE offer_id=? AND status='OPEN' AND deliver_by_utc>?`).bind(c.req.param('id'), t).first<any>()
  if (!e) return err(c, 'Offer is gone or expired', 409, { code: 'OFFER_GONE' })
  if (e.offer_kind === 'STANDARD' && !(await advanceEligible(db, u))) return err(c, `Normal sell offers can only be accepted by factories that placed a 30-day-ahead order in the last ${ELIGIBILITY_DAYS} days. Emergency offers are open to every factory.`, 403, { code: 'NOT_ELIGIBLE' })
  const me = await db.prepare(`SELECT district FROM users WHERE user_id=?`).bind(u.id).first<any>()
  const mbp = await latestMbp(db, me?.district)
  if (!mbp) return err(c, 'No benchmark price entered for your district yet', 409, { code: 'NO_BENCHMARK' })
  if (e.ask_rate_inr < mbp.mbp_inr) return err(c, 'Asking price is below the benchmark', 409, { code: 'BELOW_MBP' })

  // The factory chooses what happens to its earlier buy orders: reduce one, split the quantity across several, or reduce none (reduce = []).
  const want: any[] = Array.isArray(b.reduce) ? b.reduce : []
  const items: { order_id: string; kg: number; before: number; after: number }[] = []
  if (want.length) {
    const ok = await reducibleOrders(db, u.id, e.tea_type, t), seen = new Set<string>()
    let sum = 0
    for (const w of want) {
      const kg = +(+w?.kg).toFixed(2), o = ok.find((x) => x.order_id === w?.order_id)
      if (!o || seen.has(o.order_id)) return err(c, 'That order cannot be reduced (not yours, a different tea type, expired or already closed)', 409, { code: 'BAD_REDUCTION', order_id: w?.order_id })
      if (!(kg > 0) || kg > o.max_reduce_kg) return err(c, `Order ${o.order_id} can be reduced by at most ${o.max_reduce_kg} kg (growers already committed the rest)`, 409, { code: 'REDUCE_TOO_MUCH', order_id: o.order_id, max_kg: o.max_reduce_kg })
      seen.add(o.order_id); sum += kg
      items.push({ order_id: o.order_id, kg, before: o.target_kg, after: +(o.target_kg - kg).toFixed(2) })
    }
    if (sum > e.kg + 0.001) return err(c, `Total reduction ${sum.toFixed(2)} kg is more than the offer (${e.kg} kg)`, 409, { code: 'REDUCE_OVER_OFFER' })
  }
  // One statement pair per reduced order: the guarded UPDATE, then a log row written only if the UPDATE changed something.
  const reduceStmts = items.flatMap((i) => [
    db.prepare(`UPDATE factory_orders SET target_kg=target_kg-?1, status=CASE WHEN target_kg-?1<=0.0001 THEN 'CLOSED' ELSE status END
        WHERE order_id=?2 AND buyer_id=?3 AND status='OPEN' AND target_kg-?1 >= COALESCE((SELECT SUM(committed_kg) FROM harvest_lots WHERE order_id=?2 AND status<>'REJECTED'),0)`).bind(i.kg, i.order_id, u.id),
    db.prepare(`INSERT INTO offer_reductions(reduction_id,offer_id,order_id,kg,before_kg,after_kg,closed,created_at_utc) SELECT ?,?,?,?,?,?,?,? WHERE changes()>0`).bind(uid('RD'), e.offer_id, i.order_id, i.kg, i.before, i.after, i.after <= 0.0001 ? 1 : 0, t),
  ])
  const reductionsOut = (res: any[], base: number) => items.map((i, k) => ({ order_id: i.order_id, kg: i.kg, before_kg: i.before, after_kg: i.after, closed: i.after <= 0.0001, applied: (res[base + 2 * k]?.meta?.changes ?? 0) > 0 })).filter((x) => x.applied)

  const oid = uid('O')
  if (e.source_lot_id) {
    // A lot listed after a factory breakdown: the leaf already exists, so the lot is handed to the new factory instead of creating a new one.
    const lot = await db.prepare(`SELECT l.lot_id, l.status, l.active_buyer_id, p.compliance_status, p.banned_chemical_lock FROM harvest_lots l JOIN plots p ON p.plot_id=l.plot_id WHERE l.lot_id=?`).bind(e.source_lot_id).first<any>()
    if (!lot || lot.status === 'GRADED' || lot.status === 'REJECTED') {
      await db.prepare(`UPDATE emergency_offers SET status='EXPIRED' WHERE offer_id=? AND status='OPEN'`).bind(e.offer_id).run()
      return err(c, 'Offer is gone or expired', 409, { code: 'OFFER_GONE' })
    }
    if (lot.active_buyer_id === u.id) return err(c, 'This is your own lot', 409, { code: 'OWN_LOT' })
    if (lot.compliance_status === 'LOCKED' || lot.banned_chemical_lock) return err(c, 'Plot is locked', 409, { code: 'PLOT_LOCKED' })
    const claim = await db.prepare(`UPDATE emergency_offers SET status='ACCEPTED', accepted_by=?, accepted_at_utc=?, order_id=?, lot_id=? WHERE offer_id=? AND status='OPEN'`).bind(u.id, t, oid, lot.lot_id, e.offer_id).run()
    if (!claim.meta.changes) return err(c, 'Another factory just accepted this offer', 409, { code: 'OFFER_GONE' })
    const res = await db.batch([
      offerOrderStmt(db, oid, u.id, e, mbp.mbp_inr, t),
      // If the leaf had already reached the broken factory it has to travel again: detach it from that trip so the coordinator can add it to a new one.
      db.prepare(`UPDATE harvest_lots SET order_id=?, active_buyer_id=?,
          status=CASE WHEN COALESCE((SELECT status FROM vehicle_manifests WHERE manifest_id=harvest_lots.manifest_id),'')='DELIVERED' THEN 'PLUCKING' ELSE status END,
          manifest_id=CASE WHEN COALESCE((SELECT status FROM vehicle_manifests WHERE manifest_id=harvest_lots.manifest_id),'')='DELIVERED' THEN NULL ELSE manifest_id END
        WHERE lot_id=?`).bind(oid, u.id, lot.lot_id),
      ...reduceStmts,
    ])
    return c.json({ ok: true, order_id: oid, lot_id: lot.lot_id, deliver_by_utc: e.deliver_by_utc, reductions: reductionsOut(res, 2) })
  }
  const ready = await plotReady(db, e.plot_id, e.seller_id, t)
  if (ready.error) return err(c, ready.error, 409, { code: ready.code })
  const lid = uid('LOT'), deadline = plusH(12), qr = JSON.stringify({ l: lid, p: e.plot_id, k: e.kg, t })
  const claim = await db.prepare(`UPDATE emergency_offers SET status='ACCEPTED', accepted_by=?, accepted_at_utc=?, order_id=?, lot_id=? WHERE offer_id=? AND status='OPEN'`).bind(u.id, t, oid, lid, e.offer_id).run()
  if (!claim.meta.changes) return err(c, 'Another factory just accepted this offer', 409, { code: 'OFFER_GONE' })
  const res = await db.batch([
    offerOrderStmt(db, oid, u.id, e, mbp.mbp_inr, t),
    db.prepare(`INSERT INTO harvest_lots VALUES (?,?,?,?,?,?,NULL,?,?,?,?,NULL,?,'PLUCKING')`).bind(lid, oid, e.plot_id, e.seller_id, u.id, ready.mrl_pass_id, e.kg, Math.max(1, Math.ceil(e.kg / 20)), t, deadline, qr),
    ...reduceStmts,
  ])
  return c.json({ ok: true, order_id: oid, lot_id: lid, deliver_by_utc: e.deliver_by_utc, reductions: reductionsOut(res, 2) })
})

// Factory breakdown: every unfinished lot of that factory is listed at once as an EMERGENCY sell offer (any factory can accept).
// Reported by the factory owner (their own lots) or by an SHG coordinator for the factory of one of their lots (their cluster's lots only).
// Price = the lot's order price, raised to the SHG minimum/benchmark if that has gone up. Deliver-by = the lot's 12 h freshness deadline.
app.post('/api/factory-breakdown', async (c) => {
  const db = c.env.DB, u = c.get('user'), b = await body(c), t = nowIso()
  let buyerId: string, clusterId: string | null = null
  if (u.role === 'BUYER') buyerId = u.id
  else {
    const me = await db.prepare(`SELECT shg_cluster_id FROM users WHERE user_id=?`).bind(u.id).first<any>()
    const lot = await db.prepare(`SELECT l.active_buyer_id FROM harvest_lots l JOIN users s ON s.user_id=l.seller_id WHERE l.lot_id=? AND s.shg_cluster_id=?`).bind(String(b.lot_id ?? ''), me?.shg_cluster_id ?? '').first<any>()
    if (!lot) return err(c, 'lot not found in your SHG', 404)
    buyerId = lot.active_buyer_id; clusterId = me.shg_cluster_id
  }
  const fac = await db.prepare(`SELECT full_name FROM users WHERE user_id=?`).bind(buyerId).first<any>()
  const rs = await db.prepare(
    `SELECT l.lot_id, l.seller_id, l.plot_id, l.committed_kg, l.freshness_deadline_utc, o.tea_type, o.base_rate_inr,
            s.full_name AS seller_name, s.phone AS seller_phone, s.preferred_lang, s.shg_cluster_id, s.district, p.compliance_status, p.banned_chemical_lock
     FROM harvest_lots l JOIN factory_orders o ON o.order_id=l.order_id JOIN users s ON s.user_id=l.seller_id JOIN plots p ON p.plot_id=l.plot_id
     WHERE l.active_buyer_id=? AND l.status NOT IN ('GRADED','REJECTED') AND (? IS NULL OR s.shg_cluster_id=?) ORDER BY l.pluck_start_utc`).bind(buyerId, clusterId, clusterId).all<any>()
  const listed: any[] = [], skipped: any[] = []
  for (const l of rs.results) {
    if (l.freshness_deadline_utc <= t) { skipped.push({ lot_id: l.lot_id, reason: 'FRESHNESS_PASSED' }); continue }
    if (l.compliance_status === 'LOCKED' || l.banned_chemical_lock) { skipped.push({ lot_id: l.lot_id, reason: 'PLOT_LOCKED' }); continue }
    if (await db.prepare(`SELECT 1 FROM emergency_offers WHERE source_lot_id=? AND status='OPEN'`).bind(l.lot_id).first()) { skipped.push({ lot_id: l.lot_id, reason: 'ALREADY_LISTED' }); continue }
    const floor = await sellFloor(db, l.shg_cluster_id, l.district, l.tea_type)
    const ask = Math.max(l.base_rate_inr, floor), oid = uid('EM')
    await db.prepare(`INSERT INTO emergency_offers(offer_id,seller_id,plot_id,tea_type,kg,ask_rate_inr,placed_at_utc,deliver_by_utc,offer_kind,source_lot_id,reason) VALUES (?,?,?,?,?,?,?,?,'EMERGENCY',?,'FACTORY_BREAKDOWN')`)
      .bind(oid, l.seller_id, l.plot_id, l.tea_type, l.committed_kg, ask, t, l.freshness_deadline_utc, l.lot_id).run()
    const msg = l.preferred_lang === 'bn'
      ? `চা সাথী: ${fac?.full_name} ফ্যাক্টরিতে ব্রেকডাউন। আপনার লট ${l.lot_id} (${l.committed_kg} কেজি) এখন জরুরি বিক্রির তালিকায়, ₹${ask}/কেজি, ${fdt(l.freshness_deadline_utc)} পর্যন্ত।`
      : `Cha Saathi: ${fac?.full_name} has a breakdown. Your lot ${l.lot_id} (${l.committed_kg} kg) is now listed for emergency sale at ₹${ask}/kg until ${fdt(l.freshness_deadline_utc)}.`
    listed.push({ lot_id: l.lot_id, offer_id: oid, kg: l.committed_kg, ask_rate_inr: ask, deliver_by_utc: l.freshness_deadline_utc, seller_name: l.seller_name,
      whatsapp_link: `https://wa.me/${String(l.seller_phone).replace(/\D/g, '')}?text=${encodeURIComponent(msg)}` })
  }
  return c.json({ ok: true, factory: fac?.full_name ?? '', listed, skipped })
})

// SHG delivery log: when each lot must be picked up and must reach the factory, plus delay flags with free wa.me links.
app.get('/api/deliveries', async (c) => {
  const u = c.get('user')
  if (u.role !== 'SHG_COORD') return c.json({ lots: [] })
  const rs = await c.env.DB.prepare(
    `SELECT l.lot_id, l.committed_kg, l.status AS lot_status, l.manifest_id, m.status AS manifest_status, m.departed_hub_utc,
            o.order_id, o.order_kind, o.pickup_cutoff_utc, o.placed_at_utc,
            s.full_name AS seller_name, s.phone AS seller_phone, s.preferred_lang AS seller_lang, bu.full_name AS buyer_name, bu.phone AS buyer_phone
     FROM harvest_lots l JOIN factory_orders o ON o.order_id=l.order_id JOIN users s ON s.user_id=l.seller_id JOIN users bu ON bu.user_id=l.active_buyer_id
          LEFT JOIN vehicle_manifests m ON m.manifest_id=l.manifest_id
     WHERE s.shg_cluster_id=(SELECT shg_cluster_id FROM users WHERE user_id=?) AND l.status NOT IN ('GRADED','REJECTED') AND COALESCE(m.status,'')<>'DELIVERED'
     ORDER BY o.pickup_cutoff_utc LIMIT 100`).bind(u.id).all<any>()
  const wa = (ph: string, m: string) => `https://wa.me/${String(ph).replace(/\D/g, '')}?text=${encodeURIComponent(m)}`
  const nowMs = Date.now()
  const lots = rs.results.map(({ seller_phone, buyer_phone, seller_lang, ...r }) => {
    const reach = reachBy(r), pickedUp = !!r.departed_hub_utc
    const pickLate = !pickedUp && nowMs > Date.parse(r.pickup_cutoff_utc), reachLate = nowMs > Date.parse(reach)
    const delay = reachLate ? 'DELIVERY_OVERDUE' : pickLate ? 'PICKUP_OVERDUE' : null
    const mins = delay === 'DELIVERY_OVERDUE' ? Math.round((nowMs - Date.parse(reach)) / 60000) : delay ? Math.round((nowMs - Date.parse(r.pickup_cutoff_utc)) / 60000) : 0
    return { ...r, pickup_by_utc: r.pickup_cutoff_utc, reach_by_utc: reach, delay, delay_minutes: mins,
      whatsapp_grower: wa(seller_phone, seller_lang === 'bn'
        ? `চা সাথী: লট ${r.lot_id} ${delay === 'DELIVERY_OVERDUE' ? 'ফ্যাক্টরিতে পৌঁছানোর' : 'পিকআপের'} সময় ছিল ${fdt(delay === 'DELIVERY_OVERDUE' ? reach : r.pickup_cutoff_utc)}। দেরি হচ্ছে।`
        : `Cha Saathi: lot ${r.lot_id} was due ${delay === 'DELIVERY_OVERDUE' ? 'at the factory' : 'for pickup'} by ${fdt(delay === 'DELIVERY_OVERDUE' ? reach : r.pickup_cutoff_utc)}. It is running late.`),
      whatsapp_factory: wa(buyer_phone, `Cha Saathi: lot ${r.lot_id} (${r.committed_kg} kg) was due at your factory by ${fdt(reach)}. It is delayed; the SHG is following up.`) }
  })
  return c.json({ lots })
})

/* ---------- Health / state ---------- */
app.get('/api/health', (c) => c.json({ ok: true, app: 'cha-saathi', time: nowIso() }))

app.get('/api/state/:userId', async (c) => {
  const db = c.env.DB, id = c.get('user').id
  const user = await db.prepare(`SELECT * FROM users WHERE user_id=?`).bind(id).first<any>()
  if (!user) return err(c, 'user not found', 404)
  const col = user.role === 'BUYER' ? 'active_buyer_id' : 'seller_id', isCoord = user.role === 'SHG_COORD'
  const [plots, contracts, lots, receipts, mrl] = await Promise.all([
    db.prepare(`SELECT * FROM plots WHERE seller_id=?`).bind(id).all(),
    db.prepare(`SELECT fc.*, (SELECT full_name FROM users WHERE user_id=fc.primary_buyer_id) AS buyer_name FROM flush_contracts fc WHERE fc.primary_buyer_id=? OR fc.primary_seller_id=? OR fc.shg_cluster_id=?`).bind(id, id, user.shg_cluster_id ?? '').all(),
    db.prepare(`SELECT l.*, ROUND(12 - (julianday('now') - julianday(l.pluck_start_utc))*24, 2) AS hours_left, (SELECT pickup_cutoff_utc FROM factory_orders fo WHERE fo.order_id=l.order_id) AS pickup_cutoff_utc, (SELECT order_kind FROM factory_orders fo WHERE fo.order_id=l.order_id) AS order_kind, m.vehicle_no, m.departed_hub_utc, m.arrived_gate_utc, m.status AS manifest_status, bu.full_name AS buyer_name, su.full_name AS seller_name FROM harvest_lots l LEFT JOIN vehicle_manifests m ON m.manifest_id=l.manifest_id LEFT JOIN users bu ON bu.user_id=l.active_buyer_id LEFT JOIN users su ON su.user_id=l.seller_id WHERE ${isCoord ? 'l.seller_id IN (SELECT user_id FROM users WHERE shg_cluster_id=?) AND l.status<>\'REJECTED\'' : `l.${col}=?`} AND l.status<>'GRADED' ORDER BY hours_left`).bind(isCoord ? (user.shg_cluster_id ?? '') : id).all(),
    db.prepare(`SELECT r.*, bu.full_name AS buyer_name FROM weighbridge_receipts r JOIN users bu ON bu.user_id=r.buyer_id WHERE r.buyer_id=? OR r.seller_id=? ORDER BY r.graded_at_utc DESC LIMIT 20`).bind(id, id).all(),
    db.prepare(`SELECT mrl_pass_id, nabl_ulr_number, lab_name, valid_until_utc, total_cost_inr, member_count, status FROM mrl_passes WHERE shg_cluster_id=? ORDER BY valid_until_utc DESC LIMIT 1`).bind(user.shg_cluster_id ?? '').first(),
  ])
  const { pin_hash, ...safeUser } = user
  return c.json({ user: safeUser, plots: plots.results, contracts: contracts.results, lots: lots.results, receipts: receipts.results, mrl: mrl ?? null })
})

app.patch('/api/users/me/tea-board-qr-card', async (c) => {
  const { tea_board_qr_card_no } = await body(c)
  await c.env.DB.prepare(`UPDATE users SET tea_board_qr_card_no=? WHERE user_id=?`).bind(tea_board_qr_card_no || null, c.get('user').id).run()
  return c.json({ ok: true, badge: tea_board_qr_card_no ? 'QR_CARD_SELF_REPORTED' : 'NONE' })
})


/* ---------- Spray log & audits ---------- */
app.post('/api/spray', async (c) => {
  const db = c.env.DB, b = await body(c)
  if (!b.plot_id || !b.chemical_name) return err(c, 'plot_id and chemical_name required')
  if (!(await db.prepare(`SELECT 1 FROM plots WHERE plot_id=? AND seller_id=?`).bind(b.plot_id, b.seller_id).first())) return err(c, 'not your plot', 403)
  const chem = await db.prepare(`SELECT * FROM ppc_chemicals WHERE chemical_name=?`).bind(b.chemical_name).first<any>()
  const approved = chem ? chem.is_ppc_approved : 0
  const phi = chem ? chem.phi_days : 0
  const t = nowIso(), unlocks = plusH(phi * 24)
  await db.prepare(`INSERT INTO spray_logs VALUES (?,?,?,?,?,?,?,?)`).bind(uid('SP'), b.plot_id, b.chemical_name, approved, phi, t, unlocks, b.bottle_photo_webp_ref ?? null).run()
  if (!approved) {
    await lockPlot(db, b.plot_id, 'BANNED_CHEMICAL')
    return c.json({ ok: true, blocked: true, message: 'BANNED chemical: plot locked. Use Azadirachtin / IPM.' }, 200)
  }
  if (phi > 0) {
    await db.batch([
      db.prepare(`UPDATE plots SET phi_unlock_utc=CASE WHEN phi_unlock_utc IS NULL OR phi_unlock_utc<? THEN ? ELSE phi_unlock_utc END WHERE plot_id=?`).bind(unlocks, unlocks, b.plot_id),
      // Only this plot's pass is suspended; the SHG cluster certificate stays valid for everyone else.
      db.prepare(`UPDATE mrl_pass_plots SET plot_pass_status='SUSPENDED_PHI' WHERE plot_id=?`).bind(b.plot_id),
    ])
  }
  return c.json({ ok: true, blocked: false, phi_days: phi, unlocks_at_utc: unlocks })
})

app.post('/api/audits', async (c) => {
  const db = c.env.DB, b = await body(c)
  if (!['PASS', 'WARNING_7D', 'FAIL_LOCK'].includes(b.verdict)) return err(c, 'verdict must be PASS | WARNING_7D | FAIL_LOCK')
  const score = b.compliance_score ?? (b.verdict === 'PASS' ? 95 : b.verdict === 'WARNING_7D' ? 80 : 40)
  await db.prepare(`INSERT INTO compliance_audits VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    uid('AU'), b.flush_contract_id ?? null, b.plot_id, b.inspector_id ?? 'U3', b.inspector_role ?? 'SHG_COORD', b.audit_stage ?? 'ROUTINE_FIELD',
    b.pruning_compliant ?? 1, b.chemical_store_compliant ?? 1, b.weed_shade_compliant ?? 1, score, b.proof_photo_webp_ref ?? null, b.verdict, nowIso()).run()
  if (b.verdict === 'FAIL_LOCK') await lockPlot(db, b.plot_id, 'LAW_AUDIT_FAIL')
  else if (b.verdict === 'WARNING_7D') await db.prepare(`UPDATE plots SET compliance_status='WARNING_7D' WHERE plot_id=? AND compliance_status='COMPLIANT'`).bind(b.plot_id).run()
  else await db.prepare(`UPDATE plots SET compliance_status='COMPLIANT' WHERE plot_id=? AND compliance_status='WARNING_7D'`).bind(b.plot_id).run()
  return c.json({ ok: true, verdict: b.verdict })
})

app.post('/api/passports/:id/verify', async (c) => {
  const b = await body(c)
  await c.env.DB.prepare(`UPDATE winter_pruning_passports SET verification_status=?, verified_by_shg_id=? WHERE passport_id=?`).bind(b.status === 'REJECTED' ? 'REJECTED' : 'VERIFIED', b.shg_id ?? 'U3', c.req.param('id')).run()
  return c.json({ ok: true })
})

/* ---------- MRL composite passes ---------- */
app.post('/api/mrl-passes', async (c) => {
  const db = c.env.DB, b = await body(c), t = nowIso()
  if (!b.nabl_ulr_number || !Array.isArray(b.plot_ids) || !b.plot_ids.length) return err(c, 'nabl_ulr_number and plot_ids[] required')
  const ph = b.plot_ids.map(() => '?').join(',')
  const blocked = await db.prepare(`SELECT plot_id FROM plots WHERE plot_id IN (${ph}) AND ((phi_unlock_utc IS NOT NULL AND phi_unlock_utc>?) OR compliance_status='LOCKED')`).bind(...b.plot_ids, t).all<any>()
  if (blocked.results.length) return err(c, 'Some plots are not PHI-clear', 409, { plots: blocked.results })
  const id = uid('MRL'), members = b.member_count ?? b.plot_ids.length
  await db.batch([
    db.prepare(`INSERT INTO mrl_passes VALUES (?,?,?,?,?,?,?,NULL,?,?,?,?,'PENDING_FACTORY_VERIFY')`).bind(id, b.shg_cluster_id, b.nabl_ulr_number, b.nabl_verify_url ?? null, b.lab_name ?? null, b.report_pdf_ref ?? null,
      b.uploaded_by_shg_id, b.sampled_at_utc ?? t, b.valid_until_utc ?? plusH(24 * 90), b.total_cost_inr ?? 0, members),
    ...b.plot_ids.map((p: string) => db.prepare(`INSERT INTO mrl_pass_plots(mrl_pass_id,plot_id) VALUES (?,?)`).bind(id, p)),
  ])
  return c.json({ ok: true, mrl_pass_id: id, per_grower_split_inr: Math.round((b.total_cost_inr ?? 0) / members) })
})

app.post('/api/mrl-passes/:id/verify', async (c) => {
  const b = await body(c)
  const r = await c.env.DB.prepare(`UPDATE mrl_passes SET status=?, verified_by_buyer_id=? WHERE (mrl_pass_id=? OR nabl_ulr_number=?) AND status='PENDING_FACTORY_VERIFY'`).bind(b.approve === false ? 'REVOKED' : 'VALID', b.buyer_id, c.req.param('id'), c.req.param('id')).run()
  return r.meta.changes ? c.json({ ok: true }) : err(c, 'pass not pending', 409)
})

/* ---------- Contracts, orders, lots ---------- */
app.post('/api/contracts', async (c) => {
  const db = c.env.DB, b = await body(c)
  const days = (Date.parse(b.flush_end_utc) - Date.parse(b.flush_start_utc)) / 864e5
  if (!(days >= 28 && days <= 100)) return err(c, 'Contract must run 28–100 days (no 1-year lock-in)')
  if (b.contract_tier === 'MONTHLY_30D' && days > 35) return err(c, 'MONTHLY_30D must be ≤ 35 days')
  const id = uid('CT')
  const stmts = [db.prepare(`INSERT INTO flush_contracts VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'FLOATING_BENCHMARK_PLUS_BONUS',?,?,'ACTIVE')`).bind(
    id, b.contract_tier, b.primary_buyer_id, b.primary_seller_id, b.primary_plot_id, b.shg_cluster_id ?? null, b.protocol_id ?? null, b.tea_type, b.flush_season,
    b.flush_start_utc, b.flush_end_utc, b.committed_flush_kg, b.guaranteed_flc_bonus ?? 0, b.mrl_cost_split_mode ?? 'SHG_POOL')]
  await db.batch(stmts)
  return c.json({ ok: true, contract_id: id })
})

app.post('/api/orders', async (c) => {
  const db = c.env.DB, b = await body(c)
  const buyerRow = await db.prepare(`SELECT district FROM users WHERE user_id=?`).bind(b.buyer_id).first<any>()
  const mbp = await latestMbp(db, buyerRow?.district)
  if (!mbp) return err(c, 'No benchmark price entered for your district yet. Ask the SHG coordinator or Tea Board office.', 409, { code: 'NO_BENCHMARK' })
  if (b.base_rate_inr < mbp.mbp_inr) return err(c, `Offer ₹${b.base_rate_inr}/kg is below the benchmark ₹${mbp.mbp_inr}/kg and cannot be posted`, 409, { code: 'BELOW_MBP', benchmark_inr: mbp.mbp_inr })
  b.active_benchmark_inr = mbp.mbp_inr
  const pick = Date.parse(b.pickup_cutoff_utc)
  if (!(pick >= Date.now() + 3600e3)) return err(c, 'Pickup time must be at least 1 hour from now', 400, { code: 'PICKUP_TOO_SOON' })
  if (pick > Date.now() + 30 * 864e5) return err(c, 'Pickup time can be at most 30 days ahead', 400, { code: 'PICKUP_TOO_FAR' })
  b.pickup_cutoff_utc = new Date(pick).toISOString()
  const kind = pick - Date.now() > ADVANCE_MIN_DAYS * 864e5 ? 'ADVANCE_30D' : 'STANDARD'
  const id = uid('O'), placed = nowIso()
  try {
    await db.prepare(`INSERT INTO factory_orders(order_id,buyer_id,order_lane,contract_id,tea_type,flush_season,required_shoot_cut,required_pruning_type,target_cultivars_json,active_benchmark_inr,base_rate_inr,flc_bonus_threshold_pct,flc_bonus_inr,target_kg,pickup_cutoff_utc,status,placed_at_utc,order_kind) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'OPEN',?,?)`).bind(
      id, b.buyer_id, b.order_lane, b.contract_id ?? null, b.tea_type, b.flush_season, b.required_shoot_cut, b.required_pruning_type ?? null, JSON.stringify(b.target_cultivars ?? []),
      b.active_benchmark_inr, b.base_rate_inr, b.flc_bonus_threshold_pct ?? 60, b.flc_bonus_inr ?? 0, b.target_kg, b.pickup_cutoff_utc, placed, kind).run()
  } catch (e: any) { return err(c, 'Invalid lane/contract combination: ' + e.message) }
  return c.json({ ok: true, order_id: id, order_kind: kind, placed_at_utc: placed, pickup_by_utc: b.pickup_cutoff_utc, reach_by_utc: reachBy({ order_kind: kind, pickup_cutoff_utc: b.pickup_cutoff_utc }) })
})

app.get('/api/orders', async (c) => {
  const db = c.env.DB, lane = c.req.query('lane')
  const rs = await db.prepare(`SELECT o.*, bu.full_name AS buyer_name FROM factory_orders o JOIN users bu ON bu.user_id=o.buyer_id WHERE o.status='OPEN' AND o.pickup_cutoff_utc>?2 AND (?1 IS NULL OR o.order_lane=?1) ORDER BY o.pickup_cutoff_utc`).bind(lane ?? null, nowIso()).all<any>()
  const me = await db.prepare(`SELECT district, shg_cluster_id FROM users WHERE user_id=?`).bind(c.get('user').id).first<any>()
  const bm = await latestMbp(db, me?.district)
  const rules = me?.shg_cluster_id ? (await db.prepare(`SELECT tea_type, min_price_inr FROM shg_price_rules WHERE shg_cluster_id=?`).bind(me.shg_cluster_id).all<any>()).results : []
  return c.json(rs.results.map((o) => { const min = Math.max(rules.find((r) => r.tea_type === o.tea_type)?.min_price_inr ?? 0, bm?.mbp_inr ?? 0); return { ...o, reach_by_utc: reachBy(o), min_inr: min, below_min: o.base_rate_inr < min } }))
})

// Grower commits to an order: guards for lock, PHI, MRL and the 4-hour staggered-start rule.
app.post('/api/lots', async (c) => {
  const db = c.env.DB, b = await body(c), t = nowIso()
  const o = await db.prepare(`SELECT * FROM factory_orders WHERE order_id=? AND status='OPEN'`).bind(b.order_id).first<any>()
  const p = await db.prepare(`SELECT * FROM plots WHERE plot_id=? AND seller_id=?`).bind(b.plot_id, b.seller_id).first<any>()
  if (!o || !p) return err(c, 'order or plot not found', 404)
  if (o.pickup_cutoff_utc <= t) return err(c, 'This order has expired', 409, { code: 'ORDER_EXPIRED' })
  if (p.compliance_status === 'LOCKED' || p.banned_chemical_lock) return err(c, 'Plot is locked', 409, { code: 'PLOT_LOCKED' })
  if (p.phi_unlock_utc && p.phi_unlock_utc > t) return err(c, 'PHI period still running', 409, { code: 'PHI_ACTIVE', unlocks_at_utc: p.phi_unlock_utc })
  const mrl = await db.prepare(`SELECT m.mrl_pass_id FROM mrl_pass_plots mp JOIN mrl_passes m ON m.mrl_pass_id=mp.mrl_pass_id WHERE mp.plot_id=? AND mp.plot_pass_status='ACTIVE' AND m.status='VALID' AND m.valid_until_utc>? LIMIT 1`).bind(b.plot_id, t).first<any>()
  if (!mrl) return err(c, 'No active valid MRL pass for this plot', 409, { code: 'MRL_MISSING' })
  const owner = await db.prepare(`SELECT shg_cluster_id, district FROM users WHERE user_id=?`).bind(b.seller_id).first<any>()
  const rule = owner?.shg_cluster_id ? await db.prepare(`SELECT min_price_inr FROM shg_price_rules WHERE shg_cluster_id=? AND tea_type=?`).bind(owner.shg_cluster_id, o.tea_type).first<any>() : null
  const bm = await latestMbp(db, owner?.district)
  const effMin = Math.max(rule?.min_price_inr ?? 0, bm?.mbp_inr ?? 0)
  if (o.base_rate_inr < effMin) return err(c, `Offer ₹${o.base_rate_inr}/kg is below your SHG minimum/benchmark ₹${effMin}/kg`, 409, { code: 'BELOW_MIN_PRICE', min_inr: effMin })
  const earliest = plusH(-4, new Date(o.pickup_cutoff_utc))
  const start = b.pluck_start_utc ?? (t < earliest ? earliest : t)
  if (new Date(start).getTime() < new Date(o.pickup_cutoff_utc).getTime() - 4 * 3600e3)
    return err(c, 'Too early: plucking may start at most 4h before the pickup cutoff', 409, { code: 'STAGGER_EARLY', earliest_start_utc: plusH(-4, new Date(o.pickup_cutoff_utc)) })
  const id = uid('LOT'), deadline = plusH(12, new Date(start))
  const qr = JSON.stringify({ l: id, p: b.plot_id, k: b.committed_kg, t: start })
  await db.prepare(`INSERT INTO harvest_lots VALUES (?,?,?,?,?,?,NULL,?,?,?,?,NULL,?,'PLUCKING')`).bind(id, o.order_id, b.plot_id, b.seller_id, o.buyer_id, mrl.mrl_pass_id, b.committed_kg, b.crate_count ?? 1, start, deadline, qr).run()
  await db.prepare(`INSERT INTO order_acceptances VALUES (?,?,?,?,?)`).bind(uid('AC'), o.order_id, b.seller_id, id, t).run()
  return c.json({ ok: true, lot_id: id, freshness_deadline_utc: deadline, dispatch_qr_payload: qr })
})

// Ranking = freshness first (lots under 4 h left always on top), then quality + reliability + distance. Price is never used.
app.get('/api/queue/:buyerId', async (c) => {
  const rs = await c.env.DB.prepare(
    `SELECT l.*, ROUND(12 - (julianday('now')-julianday(l.pluck_start_utc))*24, 2) AS hours_left,
            CASE WHEN (julianday('now')-julianday(l.pluck_start_utc))*24 >= 8 THEN 1 ELSE 0 END AS pinned_red,
            (SELECT status FROM mrl_passes WHERE mrl_pass_id=l.mrl_pass_id) AS mrl_status,
            (SELECT ROUND(AVG(flc_pct),1) FROM (SELECT flc_pct FROM weighbridge_receipts r WHERE r.seller_id=l.seller_id AND r.buyer_id=l.active_buyer_id ORDER BY graded_at_utc DESC LIMIT 5)) AS quality_flc,
            (SELECT ROUND(100.0*SUM(CASE WHEN x.status='GRADED' THEN 1 ELSE 0 END)/COUNT(*),0) FROM (SELECT h.status FROM harvest_lots h WHERE h.seller_id=l.seller_id AND h.status IN ('GRADED','REJECTED') ORDER BY h.pluck_start_utc DESC LIMIT 10) x) AS reliability_pct,
            (SELECT d.km FROM hub_distances d JOIN users s ON s.shg_cluster_id=d.shg_cluster_id WHERE s.user_id=l.seller_id AND d.buyer_id=l.active_buyer_id) AS distance_km
     FROM harvest_lots l WHERE l.active_buyer_id=? AND l.status IN ('PLUCKING','AT_SHG_HUB','IN_TRANSIT')`).bind(c.req.param('buyerId')).all<any>()
  const rows = rs.results.map((r) => {
    const q = r.quality_flc == null ? 0.5 : r.quality_flc / 100, rel = r.reliability_pct == null ? 0.5 : r.reliability_pct / 100, near = r.distance_km == null ? 0.5 : Math.max(0, 1 - r.distance_km / 100)
    return { ...r, urgent: r.hours_left < 4 ? 1 : 0, rank_score: +(0.4 * q + 0.3 * rel + 0.3 * near).toFixed(3) }
  }).sort((a, b) => b.urgent - a.urgent || b.rank_score - a.rank_score || a.hours_left - b.hours_left)
  return c.json(rows)
})

// The SHG coordinator types in the distance from the hub to a factory (km). Used only for lot ranking.
app.post('/api/hub-distance', async (c) => {
  const b = await body(c), u = await c.env.DB.prepare(`SELECT shg_cluster_id FROM users WHERE user_id=?`).bind(c.get('user').id).first<any>()
  if (!u?.shg_cluster_id || !b.buyer_id || !(b.km > 0 && b.km < 1000)) return err(c, 'buyer_id and km (0-1000) required')
  await c.env.DB.prepare(`INSERT OR REPLACE INTO hub_distances VALUES (?,?,?,?,?)`).bind(u.shg_cluster_id, b.buyer_id, b.km, c.get('user').id, nowIso()).run()
  return c.json({ ok: true })
})

app.patch('/api/lots/:id/trough', async (c) => {
  const b = await body(c)
  await c.env.DB.prepare(`UPDATE harvest_lots SET assigned_trough=? WHERE lot_id=?`).bind(b.assigned_trough, c.req.param('id')).run()
  return c.json({ ok: true })
})

/* ---------- Trips: the SHG coordinator gives the status updates (no driver accounts) ---------- */
// Status of a lot's delivery = status of its trip: STAGING (at hub) -> IN_TRANSIT (left hub) -> DELIVERED (reached factory).
app.post('/api/manifests/:id/scan', async (c) => {
  const db = c.env.DB, b = await body(c), mid = await resolveManifest(c, c.req.param('id'), b.lot_id, b)
  if (!mid) return NO_TRIP(c)
  const me = await db.prepare(`SELECT shg_cluster_id FROM users WHERE user_id=?`).bind(c.get('user').id).first<any>()
  const r = await db.prepare(`UPDATE harvest_lots SET manifest_id=?, status='AT_SHG_HUB' WHERE lot_id=? AND status='PLUCKING' AND seller_id IN (SELECT user_id FROM users WHERE shg_cluster_id=?)`).bind(mid, b.lot_id, me?.shg_cluster_id ?? '').run()
  if (!r.meta.changes) return err(c, 'lot not scannable', 409)
  const veh = String(b.vehicle_no ?? '').trim().slice(0, 15).toUpperCase()
  if (veh) await db.prepare(`UPDATE vehicle_manifests SET vehicle_no=? WHERE manifest_id=? AND status='STAGING'`).bind(veh, mid).run()
  return c.json({ ok: true, manifest_id: mid })
})
// Free WhatsApp links: the coordinator taps one per grower (no API, no cost).
async function tripNotify(db: D1Database, mid: string, msg: (lotId: string, lang: string, veh: string) => string) {
  const m = await db.prepare(`SELECT vehicle_no FROM vehicle_manifests WHERE manifest_id=?`).bind(mid).first<any>()
  const ls = await db.prepare(`SELECT l.lot_id, u.full_name, u.phone, u.preferred_lang FROM harvest_lots l JOIN users u ON u.user_id=l.seller_id WHERE l.manifest_id=?`).bind(mid).all<any>()
  return ls.results.map((x) => ({ lot_id: x.lot_id, seller_name: x.full_name, whatsapp_link: `https://wa.me/${String(x.phone).replace(/\D/g, '')}?text=${encodeURIComponent(msg(x.lot_id, x.preferred_lang, m?.vehicle_no ?? ''))}` }))
}
app.post('/api/manifests/:id/depart', async (c) => {
  const db = c.env.DB, id = await resolveManifest(c, c.req.param('id'))
  if (!id) return NO_TRIP(c)
  await db.batch([
    db.prepare(`UPDATE vehicle_manifests SET status='IN_TRANSIT', departed_hub_utc=? WHERE manifest_id=? AND status='STAGING'`).bind(nowIso(), id),
    db.prepare(`UPDATE harvest_lots SET status='IN_TRANSIT' WHERE manifest_id=? AND status IN ('AT_SHG_HUB','PLUCKING')`).bind(id),
  ])
  const notify = await tripNotify(db, id, (lot, lang, veh) => lang === 'bn'
    ? `চা সাথী: আপনার লট ${lot} নিয়ে গাড়ি${veh ? ` (${veh})` : ''} হাব থেকে রওনা হয়েছে।`
    : `Cha Saathi: the truck${veh ? ` ${veh}` : ''} has left the hub with your lot ${lot}.`)
  return c.json({ ok: true, notify })
})
// "Reached factory": the coordinator's confirmation. It stops the emergency alerts for these lots.
app.post('/api/manifests/:id/arrive', async (c) => {
  const db = c.env.DB, id = await resolveManifest(c, c.req.param('id'), undefined, {}, true)
  if (!id) return NO_TRIP(c)
  const t = nowIso()
  const [r] = await db.batch([
    db.prepare(`UPDATE vehicle_manifests SET status='DELIVERED', arrived_gate_utc=?, departed_hub_utc=COALESCE(departed_hub_utc,?) WHERE manifest_id=? AND status<>'DELIVERED'`).bind(t, t, id),
    db.prepare(`UPDATE harvest_lots SET status='IN_TRANSIT' WHERE manifest_id=? AND status IN ('AT_SHG_HUB','PLUCKING')`).bind(id),
  ])
  if (!r.meta.changes) return err(c, 'Already marked as reached the factory', 409)
  const notify = await tripNotify(db, id, (lot, lang) => lang === 'bn'
    ? `চা সাথী: আপনার লট ${lot} ফ্যাক্টরিতে পৌঁছেছে।`
    : `Cha Saathi: your lot ${lot} has reached the factory.`)
  return c.json({ ok: true, manifest_id: id, arrived_at_utc: t, notify })
})
/* ---------- Watchdog & sweep ---------- */
app.get('/api/watchdog', async (c) => {
  const rs = await c.env.DB.prepare(
    `SELECT l.lot_id, l.seller_id, l.active_buyer_id, l.status, ROUND((julianday('now')-julianday(l.pluck_start_utc))*24,2) AS hours_since_pluck,
            CASE WHEN (julianday('now')-julianday(l.pluck_start_utc))*24 >= 8 THEN 'T8_LATE' ELSE 'T6_WATCH' END AS alert
     FROM harvest_lots l LEFT JOIN vehicle_manifests m ON m.manifest_id=l.manifest_id
     WHERE l.status IN ('PLUCKING','AT_SHG_HUB','IN_TRANSIT') AND COALESCE(m.status,'')<>'DELIVERED' AND (julianday('now')-julianday(l.pluck_start_utc))*24 >= 6 ORDER BY hours_since_pluck DESC`).all()
  return c.json(rs.results)
})

// Run by the Cron Trigger (no login needed, it calls sweep() directly) or by a coordinator/factory: PHI expiry, order auto-close, emergency alerts, payment escalation (no grower reply in 48h -> coordinator).
async function sweep(db: D1Database) {
  const t = nowIso()
  const out: any = {}
  const resumed = await db.prepare(`UPDATE mrl_pass_plots SET plot_pass_status='ACTIVE' WHERE plot_pass_status='SUSPENDED_PHI' AND plot_id IN (SELECT plot_id FROM plots WHERE banned_chemical_lock=0 AND compliance_status<>'LOCKED' AND (phi_unlock_utc IS NULL OR phi_unlock_utc<=?))`).bind(t).run()
  out.mrl_plots_resumed = resumed.meta.changes
  const esc48 = await db.prepare(`UPDATE weighbridge_receipts SET payment_status='DISPUTED', payment_note='No grower response in 48h' WHERE payment_status='PAID_CLAIMED' AND payment_claimed_at_utc<?`).bind(plusH(-48)).run()
  out.payments_escalated = esc48.meta.changes
  // Auto-close orders whose pickup time has passed, and expire unaccepted emergency offers.
  out.orders_closed = (await db.prepare(`UPDATE factory_orders SET status='CLOSED' WHERE status='OPEN' AND pickup_cutoff_utc<?`).bind(t).run()).meta.changes
  out.emergency_expired = (await db.prepare(`UPDATE emergency_offers SET status='EXPIRED' WHERE status='OPEN' AND deliver_by_utc<?`).bind(t).run()).meta.changes
  // Emergency alerts (see DELIVERY_LIMIT_H). Excludes anything marked "reached factory", graded or rejected.
  const over = await db.prepare(`SELECT l.lot_id, (julianday('now')-julianday(l.pluck_start_utc))*24 AS h FROM harvest_lots l LEFT JOIN vehicle_manifests m ON m.manifest_id=l.manifest_id WHERE l.status NOT IN ('GRADED','REJECTED') AND COALESCE(m.status,'')<>'DELIVERED' AND (julianday('now')-julianday(l.pluck_start_utc))*24 >= ?`).bind(DELIVERY_LIMIT_H).all<any>()
  let made = 0
  for (const l of over.results) {
    const mark = Math.floor(l.h)
    if (mark > ALERT_STOP_H) continue
    const r = await db.prepare(`INSERT OR IGNORE INTO delivery_alerts(alert_id,lot_id,hour_mark,hours_since_pluck,created_at_utc) VALUES (?,?,?,?,?)`).bind(uid('AL'), l.lot_id, mark, +l.h.toFixed(2), t).run()
    made += r.meta.changes
  }
  out.alerts_created = made
  return out
}
app.post('/api/sweep', async (c) => c.json(await sweep(c.env.DB)))
// Open emergency alerts: the latest hourly alert of each lot that has still not reached the factory.
app.get('/api/alerts', async (c) => {
  const u = c.get('user')
  const scope: Record<string, string> = {
    SHG_COORD: `s.shg_cluster_id=(SELECT shg_cluster_id FROM users WHERE user_id=?)`,
    SELLER: `l.seller_id=?`,
    BUYER: `l.active_buyer_id=?`,
  }
  if (!scope[u.role]) return c.json({ alerts: [] })
  const rs = await c.env.DB.prepare(
    `SELECT a.alert_id, a.lot_id, a.hour_mark, a.created_at_utc, l.committed_kg, l.status AS lot_status, m.status AS manifest_status,
            ROUND((julianday('now')-julianday(l.pluck_start_utc))*24,1) AS hours_since_pluck,
            (SELECT COUNT(*) FROM delivery_alerts x WHERE x.lot_id=a.lot_id) AS alerts_so_far,
            s.full_name AS seller_name, s.phone AS seller_phone, s.preferred_lang AS seller_lang, bu.full_name AS buyer_name, bu.phone AS buyer_phone
     FROM delivery_alerts a JOIN harvest_lots l ON l.lot_id=a.lot_id JOIN users s ON s.user_id=l.seller_id JOIN users bu ON bu.user_id=l.active_buyer_id
          LEFT JOIN vehicle_manifests m ON m.manifest_id=l.manifest_id
     WHERE ${scope[u.role]} AND l.status NOT IN ('GRADED','REJECTED') AND COALESCE(m.status,'')<>'DELIVERED'
       AND a.hour_mark=(SELECT MAX(y.hour_mark) FROM delivery_alerts y WHERE y.lot_id=a.lot_id)
     ORDER BY l.pluck_start_utc`).bind(u.id).all<any>()
  const wa = (ph: string, m: string) => `https://wa.me/${String(ph).replace(/\D/g, '')}?text=${encodeURIComponent(m)}`
  return c.json({ alerts: rs.results.map(({ seller_phone, buyer_phone, seller_lang, ...r }) => u.role !== 'SHG_COORD' ? r : {
    ...r,
    whatsapp_grower: wa(seller_phone, seller_lang === 'bn'
      ? `চা সাথী জরুরি: লট ${r.lot_id} তোলার ${r.hours_since_pluck} ঘণ্টা হয়ে গেছে, এখনও ফ্যাক্টরিতে পৌঁছায়নি।`
      : `Cha Saathi URGENT: lot ${r.lot_id} was plucked ${r.hours_since_pluck} h ago and has not reached the factory.`),
    whatsapp_factory: wa(buyer_phone, `Cha Saathi URGENT: lot ${r.lot_id} (${r.committed_kg} kg), plucked ${r.hours_since_pluck} h ago, has not reached you yet. Please confirm.`),
  }) })
})

/* ---------- Weighbridge, payment, ratings ---------- */
app.post('/api/receipts', async (c) => {
  const db = c.env.DB, b = await body(c)
  if (!b.tray_photo_webp_ref) return err(c, 'Tray photo is mandatory', 422, { code: 'TRAY_PHOTO_REQUIRED' })
  const lot = await db.prepare(`SELECT l.*, o.base_rate_inr, o.active_benchmark_inr, o.flc_bonus_threshold_pct, o.flc_bonus_inr FROM harvest_lots l JOIN factory_orders o ON o.order_id=l.order_id WHERE l.lot_id=?`).bind(b.lot_id).first<any>()
  if (!lot) return err(c, 'lot not found', 404)
  if (lot.active_buyer_id !== b.buyer_id) return err(c, 'lot is assigned to another factory', 403)
  if (lot.status === 'GRADED') return err(c, 'already graded', 409)
  const gross = +b.gross_kg, moist = +(b.moisture_cut_pct ?? 0), flc = +b.flc_pct, dmg = +(b.damaged_leaf_pct ?? 0)
  const net = +(gross * (1 - moist / 100)).toFixed(2)
  const rate = Math.max(lot.base_rate_inr, lot.active_benchmark_inr) + (flc >= lot.flc_bonus_threshold_pct ? lot.flc_bonus_inr : 0)
  const total = +(net * rate).toFixed(2), t = nowIso(), rid = uid('R')
  await db.batch([
    db.prepare(`INSERT INTO weighbridge_receipts(receipt_id,lot_id,buyer_id,seller_id,graded_at_utc,gross_kg,moisture_cut_pct,net_kg,flc_pct,damaged_leaf_pct,tray_photo_webp_ref,applied_rate_inr,total_payout_inr) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(rid, lot.lot_id, lot.active_buyer_id, lot.seller_id, t, gross, moist, net, flc, dmg, b.tray_photo_webp_ref, rate, total),
    db.prepare(`UPDATE harvest_lots SET status='GRADED' WHERE lot_id=?`).bind(lot.lot_id),
  ])
  const late = t > lot.freshness_deadline_utc
  const wa = `https://wa.me/?text=${encodeURIComponent(`চা সাথী ওজন স্লিপ\nলট ${lot.lot_id}\nনিট ${net} কেজি, FLC ${flc}%\nরেট ₹${rate}/কেজি\nমোট ₹${total}`)}`
  return c.json({ ok: true, receipt_id: rid, net_kg: net, applied_rate_inr: rate, total_payout_inr: total, bonus_unlocked: flc >= lot.flc_bonus_threshold_pct, past_12h_window: late, whatsapp_link: wa })
})

/* ---------- Payment: factory claims paid (UTR), grower confirms, coordinator settles disputes ---------- */
app.post('/api/receipts/:id/pay', async (c) => {
  const b = await body(c)
  if (!/^[A-Za-z0-9]{8,22}$/.test(String(b.dbt_upi_utr ?? ''))) return err(c, 'UTR must be 8–22 letters/digits')
  const r = await c.env.DB.prepare(`UPDATE weighbridge_receipts SET dbt_upi_utr=?2, payment_claimed_at_utc=?3, payment_status='PAID_CLAIMED', payment_note=NULL WHERE (receipt_id=?1 OR lot_id=?1) AND buyer_id=?4 AND payment_status IN ('UNPAID','DISPUTED')`).bind(c.req.param('id'), b.dbt_upi_utr, nowIso(), b.buyer_id).run()
  if (!r.meta.changes) return err(c, 'receipt not found, not yours, or already paid', 409)
  const g = await c.env.DB.prepare(`SELECT s.phone, s.preferred_lang, r.total_payout_inr, r.lot_id FROM weighbridge_receipts r JOIN users s ON s.user_id=r.seller_id WHERE r.receipt_id=?1 OR r.lot_id=?1`).bind(c.req.param('id')).first<any>()
  const msg = g?.preferred_lang === 'bn' ? `চা সাথী: ফ্যাক্টরি জানাচ্ছে লট ${g?.lot_id}-এর ₹${g?.total_payout_inr} পাঠানো হয়েছে (UTR ${b.dbt_upi_utr})। পেয়ে থাকলে অ্যাপে "পেয়েছি" চাপুন।` : `Cha Saathi: the factory says ₹${g?.total_payout_inr} for lot ${g?.lot_id} was sent (UTR ${b.dbt_upi_utr}). Please tap "Received" in the app if it arrived.`
  return c.json({ ok: true, status: 'PAID_CLAIMED', whatsapp_link: g ? `https://wa.me/${String(g.phone).replace(/\D/g, '')}?text=${encodeURIComponent(msg)}` : null })
})
app.post('/api/receipts/:id/confirm', async (c) => {
  const b = await body(c), t = nowIso(), got = b.received === true
  const r = await c.env.DB.prepare(`UPDATE weighbridge_receipts SET payment_status=?2, payment_note=?3, payment_confirmed_at_utc=?4, paid_at_utc=CASE WHEN ?2='CONFIRMED' THEN ?4 ELSE paid_at_utc END WHERE (receipt_id=?1 OR lot_id=?1) AND seller_id=?5 AND payment_status='PAID_CLAIMED'`)
    .bind(c.req.param('id'), got ? 'CONFIRMED' : 'DISPUTED', got ? null : (b.note ?? 'Grower says not received'), t, c.get('user').id).run()
  return r.meta.changes ? c.json({ ok: true, status: got ? 'CONFIRMED' : 'DISPUTED' }) : err(c, 'nothing to confirm', 409)
})
app.get('/api/payments/disputed', async (c) => {
  const rs = await c.env.DB.prepare(`SELECT r.receipt_id, r.lot_id, r.seller_id, r.buyer_id, r.dbt_upi_utr, r.total_payout_inr, r.payment_note, r.payment_claimed_at_utc, s.full_name AS seller_name, s.phone AS seller_phone, bu.full_name AS buyer_name, bu.phone AS buyer_phone FROM weighbridge_receipts r JOIN users s ON s.user_id=r.seller_id JOIN users bu ON bu.user_id=r.buyer_id WHERE r.payment_status='DISPUTED' AND s.shg_cluster_id=(SELECT shg_cluster_id FROM users WHERE user_id=?)`).bind(c.get('user').id).all<any>()
  const wa = (ph: string, m: string) => `https://wa.me/${String(ph).replace(/\D/g, '')}?text=${encodeURIComponent(m)}`
  return c.json(rs.results.map((r) => ({ ...r, whatsapp_grower: wa(r.seller_phone, `Cha Saathi: about lot ${r.lot_id}: ${r.payment_note ?? ''}`), whatsapp_factory: wa(r.buyer_phone, `Cha Saathi: lot ${r.lot_id} payment/weight query: ${r.payment_note ?? ''}`) })))
})
// Simple dispute note (replaces breach penalties): the grower or the factory writes what is wrong; the SHG coordinator sees it, contacts both on WhatsApp and settles it.
app.post('/api/receipts/:id/dispute', async (c) => {
  const b = await body(c), u = c.get('user'), note = String(b.note ?? '').trim().slice(0, 300)
  if (note.length < 3) return err(c, 'Write a short note about the problem')
  const r = await c.env.DB.prepare(`UPDATE weighbridge_receipts SET payment_status='DISPUTED', payment_note=?2 WHERE (receipt_id=?1 OR lot_id=?1) AND (seller_id=?3 OR buyer_id=?3) AND payment_status<>'CONFIRMED'`).bind(c.req.param('id'), `${u.role === 'SELLER' ? 'Grower' : 'Factory'}: ${note}`, u.id).run()
  return r.meta.changes ? c.json({ ok: true, status: 'DISPUTED' }) : err(c, 'receipt not found, not yours, or payment already confirmed', 409)
})
app.post('/api/receipts/:id/resolve', async (c) => {
  const b = await body(c), ok = b.outcome === 'CONFIRMED'
  const r = await c.env.DB.prepare(`UPDATE weighbridge_receipts SET payment_status=?2, payment_note=?3, paid_at_utc=CASE WHEN ?2='CONFIRMED' THEN ?4 ELSE paid_at_utc END WHERE (receipt_id=?1 OR lot_id=?1) AND payment_status='DISPUTED' AND seller_id IN (SELECT s.user_id FROM users s WHERE s.shg_cluster_id=(SELECT shg_cluster_id FROM users WHERE user_id=?5))`)
    .bind(c.req.param('id'), ok ? 'CONFIRMED' : 'UNPAID', `Settled by coordinator ${c.get('user').id}`, nowIso(), c.get('user').id).run()
  return r.meta.changes ? c.json({ ok: true }) : err(c, 'not in dispute, or the grower is not in your SHG', 409)
})

/* ---------- Prices: coordinator-entered benchmark, SHG minimum price ---------- */
const latestMbp = (db: D1Database, district?: string) => db.prepare(`SELECT * FROM benchmark_prices WHERE district=? ORDER BY month DESC LIMIT 1`).bind(district ?? '').first<any>()
app.post('/api/benchmark', async (c) => {
  const b = await body(c), u = await c.env.DB.prepare(`SELECT district FROM users WHERE user_id=?`).bind(c.get('user').id).first<any>()
  if (!/^\d{4}-\d{2}$/.test(String(b.month)) || !(b.mbp_inr > 0)) return err(c, 'month (YYYY-MM) and mbp_inr > 0 required')
  await c.env.DB.prepare(`INSERT OR REPLACE INTO benchmark_prices VALUES (?,?,?,?,?,?)`).bind(u.district, b.month, b.mbp_inr, b.source_note ?? null, c.get('user').id, nowIso()).run()
  return c.json({ ok: true })
})
app.get('/api/benchmark', async (c) => {
  const u = await c.env.DB.prepare(`SELECT district FROM users WHERE user_id=?`).bind(c.get('user').id).first<any>()
  const m = await latestMbp(c.env.DB, u?.district)
  return c.json(m ? { ...m, stale: Date.now() - Date.parse(m.updated_at_utc) > 45 * 864e5 } : {})
})
app.post('/api/shg-price', async (c) => {
  const b = await body(c), u = await c.env.DB.prepare(`SELECT district, shg_cluster_id FROM users WHERE user_id=?`).bind(c.get('user').id).first<any>()
  const m = await latestMbp(c.env.DB, u?.district)
  if (!(b.min_price_inr > 0) || !b.tea_type) return err(c, 'tea_type and min_price_inr required')
  if (!m) return err(c, 'Enter the benchmark price first', 409, { code: 'NO_BENCHMARK' })
  if (b.min_price_inr < m.mbp_inr) return err(c, `Minimum price cannot be below the benchmark ₹${m.mbp_inr}`, 409, { code: 'BELOW_BENCHMARK', benchmark_inr: m.mbp_inr })
  await c.env.DB.prepare(`INSERT OR REPLACE INTO shg_price_rules VALUES (?,?,?,?,?)`).bind(u.shg_cluster_id, b.tea_type, b.min_price_inr, c.get('user').id, nowIso()).run()
  return c.json({ ok: true })
})
app.get('/api/shg-price', async (c) => {
  const u = await c.env.DB.prepare(`SELECT shg_cluster_id FROM users WHERE user_id=?`).bind(c.get('user').id).first<any>()
  return c.json({ rules: (await c.env.DB.prepare(`SELECT tea_type, min_price_inr FROM shg_price_rules WHERE shg_cluster_id=?`).bind(u?.shg_cluster_id ?? '').all()).results })
})

/* ---------- Ledger exports ---------- */
app.get('/api/export/sales-ledger.csv', async (c) => {
  const me = c.get('user'), buyer = me.role === 'BUYER' ? me.id : c.req.query('buyer_id')
  const rs = await c.env.DB.prepare(
    `SELECT s.tea_board_qr_card_no, s.shg_cluster_id, bu.factory_reg_id, datetime(r.graded_at_utc,'+330 minutes') AS ist, o.tea_type||'-'||o.flush_season AS tf,
            r.net_kg, r.flc_pct, o.active_benchmark_inr, r.applied_rate_inr, r.total_payout_inr, m.nabl_ulr_number, r.dbt_upi_utr
     FROM weighbridge_receipts r JOIN harvest_lots l ON l.lot_id=r.lot_id JOIN factory_orders o ON o.order_id=l.order_id
     JOIN users s ON s.user_id=r.seller_id JOIN users bu ON bu.user_id=r.buyer_id LEFT JOIN mrl_passes m ON m.mrl_pass_id=l.mrl_pass_id
     WHERE (?1 IS NULL OR r.buyer_id=?1) ORDER BY r.graded_at_utc`).bind(buyer ?? null).all<any>()
  const head = ['tea_board_qr_card_no', 'shg_cluster_id', 'factory_reg_id', 'sale_datetime_ist', 'tea_type_flush', 'net_green_leaf_kg', 'flc_quality_pct', 'mbp_benchmark_inr', 'final_rate_inr_kg', 'net_payout_inr', 'mrl_cert_ref', 'dbt_upi_utr']
  const lines = rs.results.map((r) => [r.tea_board_qr_card_no, r.shg_cluster_id, r.factory_reg_id, r.ist, r.tf, r.net_kg, r.flc_pct, r.active_benchmark_inr, r.applied_rate_inr, r.total_payout_inr, r.nabl_ulr_number, r.dbt_upi_utr].map(esc).join(','))
  await c.env.DB.prepare(`UPDATE weighbridge_receipts SET ledger_exported_at_utc=? WHERE (?2 IS NULL OR buyer_id=?2)`).bind(nowIso(), buyer ?? null).run()
  return new Response('\uFEFF' + head.join(',') + '\n' + lines.join('\n') + '\n', { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="sales_ledger.csv"' } })
})

app.get('/api/export/audit-pack', async (c) => {
  const me = c.get('user'), buyer = me.role === 'BUYER' ? me.id : c.req.query('buyer_id')
  const s = await c.env.DB.prepare(
    `SELECT COUNT(*) AS receipts, ROUND(SUM(r.net_kg),1) AS total_net_kg, ROUND(SUM(r.flc_pct*r.net_kg)/SUM(r.net_kg),1) AS weighted_avg_flc_pct, ROUND(SUM(r.total_payout_inr),0) AS total_payout_inr,
            ROUND(100.0*SUM(CASE WHEN l.mrl_pass_id IS NOT NULL THEN 1 ELSE 0 END)/COUNT(*),1) AS mrl_compliance_pct,
            SUM(CASE WHEN r.dbt_upi_utr IS NULL THEN 1 ELSE 0 END) AS unpaid_receipts
     FROM weighbridge_receipts r JOIN harvest_lots l ON l.lot_id=r.lot_id WHERE (?1 IS NULL OR r.buyer_id=?1)`).bind(buyer ?? null).first()
  return c.json({ generated_at_utc: nowIso(), pack: 'Evidence summary (not an official Tea Board format)', summary: s })
})

/* ---------- Static PWA fallback ---------- */
app.all('*', (c) => (c.req.path.startsWith('/api/') ? c.json({ error: 'not found' }, 404) : c.env.ASSETS.fetch(c.req.raw)))

export default {
  fetch: app.fetch,
  // Add `[triggers] crons = ["*/5 * * * *"]` to wrangler.toml. Runs sweep() directly: no HTTP call, so no login is involved.
  scheduled: async (_e: ScheduledController, env: Env, ctx: ExecutionContext) => { ctx.waitUntil(sweep(env.DB)) },
}
