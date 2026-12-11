/**
 * Billing accounts, configuration and the event log in PostgreSQL (601_billing.sql), with the Firestore BillingAccount
 * shape kept: getAccount() returns the document the Firebase engine would read (times as epoch ms, wallet.balance_micros
 * and earnings_micros filled from their columns). Money columns are never written from a document: only
 * `balance_micros = balance_micros + delta` in the transaction that writes the ledger row (wallet.js / metering.js).
 *
 * `db` is a pg Pool or a client inside a transaction; functions that must see their own writes take the client.
 */
import { createHash } from "node:crypto";
import { core, gst, bad, precondition, agencyKey, subKey, curOf, BillingError } from "./core.js";

const MONEY = new Set(["id", "earnings_micros"]);

/** Row -> BillingAccount document. */
export function accountFromRow(r) {
  if (!r) return null;
  const doc = r.doc || {};
  return {
    ...doc,
    id: r.id,
    scope: r.scope,
    owner_id: r.owner_id,
    agency_id: r.agency_id,
    status: r.status,
    plan_kind: r.plan_kind,
    plan_id: r.plan_id,
    currency: r.currency,
    wallet: { ...(doc.wallet || {}), balance_micros: Number(r.balance_micros) || 0 },
    earnings_micros: Number(r.earnings_micros) || 0,
    version: r.version,
  };
}

/** Document -> the jsonb part (columns and money removed). */
function docPart(acc) {
  const out = {};
  for (const [k, v] of Object.entries(acc || {})) {
    if (MONEY.has(k) || ["scope", "owner_id", "agency_id", "status", "plan_kind", "plan_id", "currency", "version"].includes(k)) continue;
    out[k] = v;
  }
  if (out.wallet) {
    const { balance_micros: _b, ...w } = out.wallet;
    out.wallet = w;
  }
  return out;
}

export async function getAccount(db, key, { forUpdate = false } = {}) {
  const { rows } = await db.query(`SELECT * FROM billing_accounts WHERE id = $1${forUpdate ? " FOR UPDATE" : ""}`, [key]);
  return accountFromRow(rows[0]);
}

/**
 * Writes the account's document fields and columns (status, plan, ...). Balance / earnings are left as they are in
 * the row. Returns the stored account.
 */
export async function saveAccount(db, acc, now = Date.now()) {
  const d = docPart({ ...acc, updated_at: new Date(now).toISOString() });
  const { rows } = await db.query(
    `UPDATE billing_accounts SET doc = $2, status = $3, plan_kind = $4, plan_id = $5, currency = $6, agency_id = $7,
            version = version + 1, updated_at = to_timestamp($8 / 1000.0)
      WHERE id = $1 RETURNING *`,
    [acc.id, d, acc.status, acc.plan_kind ?? null, acc.plan_id ?? null, curOf(acc), acc.agency_id ?? null, now],
  );
  if (!rows[0]) throw precondition("Billing account not found.");
  return accountFromRow(rows[0]);
}

/** Field-level change in one transaction: `patch` is an object or (current) => object. `db` must be a transaction client. */
export async function patchAccount(db, key, patch, now = Date.now()) {
  const cur = await getAccount(db, key, { forUpdate: true });
  if (!cur) throw precondition("Billing account not found.");
  const p = typeof patch === "function" ? patch(cur) : patch;
  const { id: _i, ...fields } = p || {};
  return saveAccount(db, { ...cur, ...fields }, now);
}

/** A new BillingAccount, exactly the defaults of service.ensureAccount (Firebase). */
export function newAccountDoc(key, { name = "", email = "", agencyId = null, currency = "usd", now = Date.now() } = {}) {
  const isAgency = key.startsWith("agency_");
  return {
    id: key,
    scope: isAgency ? "agency" : "subaccount",
    owner_id: key.replace(/^(agency|sub)_/, ""),
    agency_id: isAgency ? key.slice("agency_".length) : agencyId,
    currency,
    customer_id: null,
    customer_provider: null,
    plan_kind: "platform",
    plan_id: isAgency ? core.DEFAULT_TRIAL_PLAN : null,
    interval: "monthly",
    status: isAgency ? "incomplete" : "none",
    trial_end: null,
    current_period_start: null,
    current_period_end: null,
    cancel_at_period_end: false,
    addons: {},
    credit_cents: 0,
    default_payment_method_id: null,
    attempt_count: 0,
    next_retry_at: null,
    billing_details: { name, email, phone: "", tax_id: "", address: { line1: "", city: "", state: "", postal_code: "", country: "" } },
    wallet: { balance_micros: 0, auto_recharge: { enabled: false, threshold_cents: 1000, amount_cents: 2500 }, block_on_empty: true },
    rebilling: { enabled: false, markup_percent: 0 },
    earnings_micros: 0,
    stripe_connect: { connected: false },
    created_at: new Date(now).toISOString(),
  };
}

/** Inserts a whole account (loader / ensureAccount). Existing rows are left alone unless `replace`. */
export async function insertAccount(db, acc, { replace = false } = {}) {
  const d = docPart(acc);
  const created = Date.parse(acc.created_at || "") || Date.now();
  const sql = `INSERT INTO billing_accounts (id, scope, owner_id, agency_id, status, plan_kind, plan_id, currency, balance_micros, earnings_micros, doc, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, to_timestamp($12 / 1000.0), now())
               ON CONFLICT (id) DO ${replace ? `UPDATE SET scope = EXCLUDED.scope, owner_id = EXCLUDED.owner_id, agency_id = EXCLUDED.agency_id, status = EXCLUDED.status,
                 plan_kind = EXCLUDED.plan_kind, plan_id = EXCLUDED.plan_id, currency = EXCLUDED.currency, balance_micros = EXCLUDED.balance_micros,
                 earnings_micros = EXCLUDED.earnings_micros, doc = EXCLUDED.doc, updated_at = now()
               WHERE (billing_accounts.doc, billing_accounts.balance_micros, billing_accounts.status) IS DISTINCT FROM (EXCLUDED.doc, EXCLUDED.balance_micros, EXCLUDED.status)` : "NOTHING"}
               RETURNING *`;
  const { rows } = await db.query(sql, [
    acc.id, acc.scope || (acc.id.startsWith("agency_") ? "agency" : "subaccount"), acc.owner_id || acc.id.replace(/^(agency|sub)_/, ""), acc.agency_id ?? null,
    acc.status || "none", acc.plan_kind ?? null, acc.plan_id ?? null, curOf(acc), Math.round(Number(acc.wallet?.balance_micros) || 0),
    Math.round(Number(acc.earnings_micros) || 0), d, created,
  ]);
  return rows[0] ? accountFromRow(rows[0]) : null;
}

/** The account, created with the Firebase defaults when missing (agency: "incomplete"; sub-account wallet: "none"). */
export async function ensureAccount(db, key, now = Date.now()) {
  const existing = await getAccount(db, key);
  if (existing) return existing;
  const isAgency = key.startsWith("agency_");
  const ownerId = key.replace(/^(agency|sub)_/, "");
  let name = "";
  let email = "";
  let agencyId = isAgency ? ownerId : null;
  let currency = "usd";
  if (isAgency) {
    const { rows } = await db.query("SELECT name, owner_email, currency FROM agencies WHERE id = $1", [ownerId]);
    if (rows[0]) { name = rows[0].name || ""; email = rows[0].owner_email || ""; }
  } else {
    const { rows } = await db.query("SELECT agency_id, name, email, owner_email FROM sub_accounts WHERE id = $1", [ownerId]);
    if (rows[0]) { agencyId = rows[0].agency_id || null; name = rows[0].name || ""; email = rows[0].email || rows[0].owner_email || ""; }
    if (agencyId) {
      const ag = await getAccount(db, agencyKey(agencyId));
      if (ag) currency = curOf(ag);
    }
  }
  const acc = newAccountDoc(key, { name, email, agencyId, currency, now });
  const made = await insertAccount(db, acc);
  if (made) await logEvent(db, "account.created", made, {});
  return made || getAccount(db, key);
}

/** BillingEvent row. */
export async function logEvent(db, type, acc, data = {}) {
  await db.query("INSERT INTO billing_events (type, account_key, agency_id, data) VALUES ($1, $2, $3, $4)", [type, acc?.id || null, acc?.agency_id || null, data || {}]);
}

/* ---- configuration (BillingConfig) ------------------------------------------------------------------------------ */

export async function getConfig(db, id) {
  const { rows } = await db.query("SELECT data FROM billing_config WHERE id = $1", [id]);
  return rows[0]?.data || null;
}

export async function setConfig(db, id, data, by = null) {
  await db.query(
    `INSERT INTO billing_config (id, data, updated_at, updated_by) VALUES ($1, $2, now(), $3)
     ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [id, data || {}, by],
  );
}

/** Prices for USD accounts: the code catalogue (core.cjs), unchanged. */
export const USD_BOOK = {
  currency: "usd",
  available: true,
  plan: (id, interval) => {
    const p = core.getPlan(id);
    if (!p) throw bad("Unknown plan.");
    return core.planPrice(p, interval);
  },
  addon: (id) => core.getAddon(id)?.price_monthly ?? null,
  version: () => "code-v1",
  pause: () => core.PAUSE_PRICE_CENTS,
  wallet: () => ({ topupMin: 500, topupMax: 500000, rechargeMin: 1000, rechargeMax: 500000, thresholdMin: 500 }),
  usage: (category) => core.RATE_CARD[category]?.micros ?? null,
};

/** BillingConfig/prices[<CUR>][plan] field for each billing period: { month, quarter, year } (minor units, period total). */
const PRICE_FIELD = { monthly: "month", quarterly: "quarter", yearly: "year" };

/** Port of service.makeBook: BillingConfig/prices[<CUR>]; a missing price refuses the operation (never a guessed price). */
export function makeBook(currency, table) {
  const CUR = currency.toUpperCase();
  const missing = () => precondition(`Prices in ${CUR} are not set yet.`);
  const amount = (v, field) => {
    const n = v !== null && typeof v === "object" ? v[field] : v;
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  };
  return {
    currency,
    available: Boolean(table),
    plan(id, interval) {
      if (!core.getPlan(id)) throw bad("Unknown plan.");
      const n = amount(table?.[id], PRICE_FIELD[interval] || "month");
      if (n === null) throw missing();
      return n;
    },
    addon(id) {
      if (!core.getAddon(id)) return null;
      const n = amount(table?.addons?.[id], "month");
      if (n === null) throw missing();
      return n;
    },
    version(id) {
      if (table?.version !== undefined && table?.version !== null) return `${currency}-v${String(table.version).slice(0, 40)}`;
      return `${currency}-${createHash("sha256").update(JSON.stringify(table?.[id] ?? null)).digest("hex").slice(0, 10)}`;
    },
    pause() {
      const n = amount(table?.pause, "month");
      if (n === null) throw missing();
      return n;
    },
    wallet() {
      const w = table?.wallet || {};
      const min = amount(w.topup_min);
      const max = amount(w.topup_max);
      if (min === null || max === null || min > max) throw precondition(`Wallet top-up limits in ${CUR} are not set yet.`);
      return { topupMin: min, topupMax: max, rechargeMin: amount(w.recharge_min) ?? min, rechargeMax: amount(w.recharge_max) ?? max, thresholdMin: amount(w.threshold_min) ?? 0 };
    },
    usage(category) {
      const n = table?.usage?.[category];
      return Number.isSafeInteger(n) && n >= 0 ? n : null;
    },
  };
}

export async function priceBook(db, currency) {
  const cur = String(currency || "usd").toLowerCase();
  if (cur === "usd") return USD_BOOK;
  const cfg = (await getConfig(db, "prices")) || {};
  return makeBook(cur, cfg[cur.toUpperCase()] || null);
}

/** Base usage cost in micros of the agency's currency, or null when that currency has no rate for it yet. */
export async function usageBase(db, currency, category, units) {
  if (currency === "usd") return core.usageCost(category, units);
  const rate = (await priceBook(db, currency)).usage(category);
  if (rate === null) return null;
  return Math.round(rate * Math.max(Number(units) || 0, 0));
}

export async function trialDays(db) {
  return core.trialDaysOf((await getConfig(db, "trial_policy"))?.trial_days);
}

/** BillingConfig/tax_profile when GST invoicing is on and valid, else null. */
export async function platformTaxProfile(db) {
  const d = await getConfig(db, "tax_profile");
  return d && d.enabled && gst.isGstSeller(d) ? d : null;
}

export { agencyKey, subKey, curOf, BillingError };
