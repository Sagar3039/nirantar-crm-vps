/**
 * The daily billing sweep (worker): the VPS version of billingTick (service.tick / renewLocked / dunningState) and
 * lifecycleTick (lifecycle.js), for a platform WITHOUT a payment gateway (DECISIONS.md #10, "manual" provider):
 *
 *   trial ends / period ends        -> the period's invoice is issued (open, manual payment) and the account goes
 *                                      past_due with the Firebase timeline: full access for GRACE_DAYS (21) from the
 *                                      invoice, reminders on the dunning days (3, 7, 14, 21, 30), "unpaid" (locked,
 *                                      retention clock started) after DUNNING_WINDOW_DAYS (30). Paying the invoice
 *                                      (invoices.payInvoice: admin records the bank transfer) makes it active again
 *                                      for the period it paid. A connected gateway would instead charge here.
 *   cancel at period end            -> canceled at the period end (terminated_at = now)
 *   grace over                      -> core.accessFor says "restricted": billing_locked + TenantLock markers (locks.js)
 *   canceled / unpaid / trial_expired / expired (core.PURGEABLE_STATUSES)
 *                                   -> retention: 90 days from terminated_at (stamped by the first run when missing),
 *                                      reminders at 60 / 30 / 5 days left; never deleted without the final reminder at
 *                                      least 5 days old; then "agency.purge_due". The purge itself (purge.js) only
 *                                      runs with BILLING_PURGE=on; otherwise it is listed for the platform admin.
 *   sub-account / agency someone asked to delete -> purged once its undo window is over (REQUESTED_DELETIONS=off stops
 *                                      it). Its own switch: BILLING_PURGE is about customers who stopped paying, and while
 *                                      one switch ruled both, accounts people had deleted stayed in their lists for good.
 *   trial ending in 7 / 3 / 1 days, wallet empty -> notices
 * Every transition writes billing_events and is idempotent: a second run the same day changes nothing.
 */
import { withTx } from "../db/tx.js";
import { core, isoOrNull, curOf } from "./core.js";
import { getAccount, saveAccount, logEvent, priceBook, accountFromRow, agencyKey } from "./accounts.js";
import { createInvoice, invoiceIdFor, listInvoices } from "./invoices.js";
import { syncBillingLock } from "./locks.js";
import { queueNotice } from "./notices.js";
import { purgeAgency } from "./purge.js";

const DAY = core.DAY;
const DUE_STATUSES = ["active", "trialing", "past_due", "paused"];
const OPEN = ["open", "pending", "requires_action"];
const TRIAL_NOTICE_DAYS = [7, 3, 1];
/** Days a manual-payment invoice is due after it is issued (the grace period runs from the issue, like a failed charge). */
export const INVOICE_DUE_DAYS = 7;
const ACTOR = { type: "system", id: "billing_sweep" };

const isDue = (acc, now) => {
  if (acc.status === "active" && acc.cancel_at_period_end && acc.current_period_end && now >= acc.current_period_end) return true;
  if (acc.status === "trialing" && acc.trial_end && now >= acc.trial_end) return true;
  // An active account without a period end (grandfathered / complimentary) is never due.
  if ((acc.status === "active" || acc.status === "paused") && acc.current_period_end && now >= acc.current_period_end) return true;
  return acc.status === "past_due" && (!acc.next_retry_at || now >= acc.next_retry_at);
};

/** A dunning step for an unpaid invoice (port of service.dunningState). Pure. */
export function dunningState(acc, failure, now) {
  const a = { ...acc };
  const events = [];
  if (!a.past_due_since) a.past_due_since = now;
  a.attempt_count = (a.attempt_count || 0) + 1;
  a.last_failure = { code: failure.code, message: failure.message };
  const windowEnd = a.past_due_since + core.DUNNING_WINDOW_DAYS * DAY;
  if (now >= windowEnd) {
    Object.assign(a, { status: "unpaid", next_retry_at: null, terminated_at: now, pause: null });
    events.push(["customer.subscription.updated", { status: "unpaid" }]);
  } else {
    a.status = "past_due";
    const gap = core.DUNNING_RETRY_DAYS[Math.min(a.attempt_count - 1, core.DUNNING_RETRY_DAYS.length - 1)] * DAY;
    a.next_retry_at = Math.min(now + gap, windowEnd);
  }
  return { acc: a, events };
}

/** Lines of a renewal (plan + add-ons, or the pause price) in the account's currency (port of renewalLines). */
function renewalLines(acc, book) {
  if (acc.pause?.active) return [{ description: "Account pause", amount_cents: book.pause() }];
  const plan = core.getPlan(acc.plan_id);
  const lines = [];
  const price = acc.price_snapshot?.amount_minor ?? (plan ? book.plan(plan.id, acc.interval) : 0);
  lines.push({ description: `${plan?.name || acc.plan_name || "Plan"} (${acc.interval || "monthly"})`, amount_cents: price });
  for (const id of Object.keys(acc.addons || {})) {
    const a = core.getAddon(id);
    if (!a) continue;
    const p = acc.addons[id]?.price_minor ?? book.addon(id) ?? 0;
    lines.push({ description: a.name, amount_cents: p * core.intervalMonths(acc.interval) });
  }
  return lines;
}

/** One account's renewal / dunning step (holds the row lock). -> { result } | { skipped } */
export async function renewAccount(pool, key, now = Date.now(), ctx = {}) {
  return withTx(pool, ACTOR, async (tx) => {
    const acc = await getAccount(tx, key, { forUpdate: true });
    if (!acc) return { skipped: "no_account" };
    if (acc.platform_suspended || acc.status === "suspended") return { skipped: "suspended" };
    if (!isDue(acc, now)) return { skipped: "not_due" };

    if (acc.status === "active" && acc.cancel_at_period_end && now >= acc.current_period_end) {
      const next = await saveAccount(tx, { ...acc, status: "canceled", canceled_at: now, terminated_at: now, cancel_at_period_end: false }, now);
      await logEvent(tx, "customer.subscription.deleted", next, { reason: "period_end" });
      await queueNotice(tx, { id: `subscription_ended:${key}:${now}`, kind: "subscription_ended", acc: next, data: { status: "canceled", deletion_at: day(now + core.RETENTION_DAYS * DAY) }, ...ctx });
      return { result: "canceled" };
    }

    const trialDue = acc.status === "trialing" && acc.trial_end && now >= acc.trial_end;
    const periodDue = (acc.status === "active" || acc.status === "paused") && acc.current_period_end && now >= acc.current_period_end;
    const live = (await listInvoices(tx, key, { limit: 50 })).find((i) => OPEN.includes(i.status) && ["subscription", "saas"].includes(i.type)) || null;

    if (trialDue || periodDue) {
      if (trialDue) await logEvent(tx, "customer.subscription.trial_will_end", acc, {});
      const book = await priceBook(tx, curOf(acc));
      const interval = acc.pause?.active ? "monthly" : acc.interval;
      const start = periodDue ? acc.current_period_end : acc.trial_end;
      const end = core.addPeriod(start, interval);
      let lines;
      try { lines = renewalLines(acc, book); } catch (err) { return { skipped: "no_price", error: err.message }; }
      const anchor = periodDue ? acc.current_period_end : acc.trial_end;
      const { invoice } = await createInvoice(tx, acc, {
        id: invoiceIdFor("rn", key, anchor, interval, acc.plan_kind === "saas" ? acc.saas_plan_id : acc.plan_id),
        type: acc.plan_kind === "saas" ? "saas" : "subscription",
        description: acc.pause?.active ? "Account pause" : `${core.getPlan(acc.plan_id)?.name || acc.plan_name || "Plan"} subscription`,
        lines, period_start: start, period_end: end, due_at: now + INVOICE_DUE_DAYS * DAY,
        on_paid: { kind: "renewal", period_start: start, period_end: end, interval, from_period_end: acc.current_period_end ?? null },
        on_failed: "dunning",
      }, now);
      if (invoice.status === "paid") {
        // Covered by account credit: the period starts at once.
        const next = await saveAccount(tx, { ...acc, status: acc.pause?.active ? "paused" : "active", trial_end: null, current_period_start: start, current_period_end: end }, now);
        await logEvent(tx, "invoice.paid", next, { invoice: invoice.id, amount: 0, credit: true });
        return { result: "paid", invoice: invoice.id };
      }
      const d = dunningState({ ...acc, status: "past_due", past_due_since: null, attempt_count: 0 }, { code: "awaiting_payment", message: `Invoice ${invoice.number} is waiting for payment.` }, now);
      const next = await saveAccount(tx, { ...d.acc, trial_end: trialDue ? acc.trial_end : acc.trial_end ?? null, open_invoice_id: invoice.id }, now);
      await logEvent(tx, "invoice.payment_due", next, { invoice: invoice.id, number: invoice.number, amount: invoice.total_minor });
      await queueNotice(tx, { id: `invoice_due:${invoice.id}`, kind: "invoice_due", acc: next, data: { invoice_id: invoice.id, number: invoice.number, amount_minor: invoice.total_minor, currency: invoice.currency, due: day(now + INVOICE_DUE_DAYS * DAY) }, ...ctx });
      return { result: "past_due", invoice: invoice.id };
    }

    // past_due: a reminder step (a gateway would retry the charge here).
    const d = dunningState(acc, { code: "awaiting_payment", message: live ? `Invoice ${live.number} is waiting for payment.` : "Payment is overdue." }, now);
    const next = await saveAccount(tx, d.acc, now);
    for (const [type, data] of d.events) await logEvent(tx, type, next, data);
    if (next.status === "unpaid") {
      await queueNotice(tx, { id: `subscription_ended:${key}:${now}`, kind: "subscription_ended", acc: next, data: { status: "unpaid", deletion_at: day(now + core.RETENTION_DAYS * DAY) }, ...ctx });
    } else {
      const access = core.accessFor(next, now);
      await queueNotice(tx, { id: `payment_reminder:${live?.id || key}:${next.attempt_count}`, kind: "payment_reminder", acc: next, data: { number: live?.number || "", amount_minor: live?.total_minor || 0, currency: live?.currency, grace_days_left: access.grace_days_left }, ...ctx });
    }
    return { result: next.status };
  });
}

const day = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Retention reminders / purge scheduling of one locked agency account (port of lifecycle.tick, agency part). */
async function retentionStep(pool, acc, now, ctx, purgeEnabled, log, files = null) {
  return withTx(pool, ACTOR, async (tx) => {
    const cur = await getAccount(tx, acc.id, { forUpdate: true });
    if (!cur || !core.PURGEABLE_STATUSES.includes(cur.status) || cur.scope !== "agency") return null;
    if (!cur.terminated_at) {
      const next = await saveAccount(tx, { ...cur, terminated_at: now, deletion_reminders_sent: [] }, now);
      await logEvent(tx, "agency.retention_started", next, { deletion_at: new Date(now + core.RETENTION_DAYS * DAY).toISOString() });
      return "retention_started";
    }
    const delAt = core.deletionAt(cur);
    if (!delAt) return null;
    const daysLeft = Math.ceil((delAt - now) / DAY);
    const finalDays = Math.min(...core.DELETION_REMINDER_DAYS);
    if (daysLeft <= 0) {
      if (!cur.final_reminder_at) {
        const next = await saveAccount(tx, { ...cur, final_reminder_at: now, deletion_reminders_sent: [...new Set([...(cur.deletion_reminders_sent || []), ...core.DELETION_REMINDER_DAYS])] }, now);
        await logEvent(tx, "agency.deletion_reminder", next, { days_left: finalDays, deletion_at: new Date(now + finalDays * DAY).toISOString() });
        await queueNotice(tx, { id: `deletion_reminder:${cur.id}:${finalDays}:${cur.terminated_at}`, kind: "deletion_reminder", acc: next, data: { days_left: finalDays, deletion_at: day(now + finalDays * DAY) }, ...ctx });
        return "reminder";
      }
      if (now - cur.final_reminder_at < finalDays * DAY) return null;
      if (!cur.purge_due_at) {
        await saveAccount(tx, { ...cur, purge_due_at: now }, now);
        await logEvent(tx, "agency.purge_due", cur, { agency: cur.owner_id });
      }
      return "purge_due";
    }
    const sent = cur.deletion_reminders_sent || [];
    const due = core.DELETION_REMINDER_DAYS.find((r) => daysLeft <= r && !sent.includes(r));
    if (due === undefined) return null;
    const remindersNow = core.DELETION_REMINDER_DAYS.filter((r) => daysLeft <= r);
    const isFinal = remindersNow.includes(finalDays);
    const next = await saveAccount(tx, { ...cur, deletion_reminders_sent: [...new Set([...sent, ...remindersNow])], ...(isFinal ? { final_reminder_at: now } : {}) }, now);
    await logEvent(tx, "agency.deletion_reminder", next, { days_left: daysLeft, deletion_at: new Date(delAt).toISOString() });
    await queueNotice(tx, { id: `deletion_reminder:${cur.id}:${due}:${cur.terminated_at}`, kind: "deletion_reminder", acc: next, data: { days_left: daysLeft, deletion_at: day(delAt) }, ...ctx });
    return "reminder";
  }).then(async (r) => {
    if (r === "purge_due" && purgeEnabled) {
      // Logins the purge removes leave support and the suggestions board too (lifecycle.purgeAgency). Imported here,
      // not at the top: src/support pulls in the e-mail module, which needs the billing hooks.
      const { eraseLoginFromSupport } = await import("../support/index.js");
      const out = await purgeAgency(pool, acc.owner_id, { log, files, eraseLogin: (uid) => eraseLoginFromSupport(pool, uid, { files }) });
      await logEvent(pool, out.complete ? "agency.purged" : "agency.purge_partial", acc, out);
      return out.complete ? "purged" : "purge_due";
    }
    return r;
  });
}

/**
 * The whole sweep. opts: { now, purge (bool, default env BILLING_PURGE=on), purgeRequested (bool, default on: what people
 * asked to delete; env REQUESTED_DELETIONS=off), brand, appUrl, pageSize, log, files (the
 * files store config: a purge removes the workspace's folders too) }.
 * -> counts (and per-account results for the admin "run sweep" button).
 */
export async function billingSweep(pool, { now = Date.now(), purge = process.env.BILLING_PURGE === "on", purgeRequested = process.env.REQUESTED_DELETIONS !== "off", brand, appUrl, pageSize = 500, log = () => {}, files = null } = {}) {
  const ctx = { brand, appUrl };
  const out = { checked: 0, results: [], locks: 0, retention: {}, trial_notices: 0, low_balance: 0, sub_accounts_purged: 0, sub_accounts_purge_due: 0, agencies_purged: 0, agencies_purge_due: 0, deletion_refused: 0, errors: 0 };
  // 1. renewals / dunning / cancel at period end
  let after = "";
  for (;;) {
    const { rows } = await pool.query("SELECT * FROM billing_accounts WHERE status = ANY($1::text[]) AND id > $2 ORDER BY id LIMIT $3", [DUE_STATUSES, after, pageSize]);
    for (const row of rows) {
      out.checked++;
      const acc = accountFromRow(row);
      try {
        if (isDue(acc, now)) {
          const r = await renewAccount(pool, acc.id, now, ctx);
          if (r && !r.skipped) out.results.push({ key: acc.id, ...r });
        }
        if (acc.status === "trialing" && acc.trial_end) {
          const left = Math.ceil((acc.trial_end - now) / DAY);
          const at = TRIAL_NOTICE_DAYS.find((d) => left === d);
          if (at) out.trial_notices += await queueNotice(pool, { id: `trial_ending:${acc.id}:${at}:${acc.trial_end}`, kind: "trial_ending", acc, data: { days: at, trial_end: day(acc.trial_end), plan_name: core.getPlan(acc.plan_id)?.name }, ...ctx });
        }
        // Time alone can lock an account (end of the grace period): re-mirror daily.
        const locked = await syncBillingLock(pool, acc.id, now);
        if (locked) {
          out.locks++;
          if (acc.scope === "agency" && acc.past_due_since) {
            const inv = acc.open_invoice_id ? (await pool.query("SELECT number FROM billing_invoices WHERE id = $1", [acc.open_invoice_id])).rows[0] : null;
            await queueNotice(pool, { id: `account_locked:${acc.id}:${acc.past_due_since}`, kind: "account_locked", acc, data: { number: inv?.number || "" }, ...ctx });
          }
        }
      } catch (err) {
        out.errors++;
        log(`[billing] sweep ${acc.id}: ${err.message}`);
      }
    }
    if (rows.length < pageSize) break;
    after = rows[rows.length - 1].id;
  }
  // 2. locked accounts: lock mirror + retention / purge
  const locked = await pool.query("SELECT * FROM billing_accounts WHERE status = ANY($1::text[]) OR status = 'suspended'", [core.PURGEABLE_STATUSES]);
  for (const row of locked.rows) {
    const acc = accountFromRow(row);
    try {
      if (await syncBillingLock(pool, acc.id, now)) out.locks++;
      if (core.PURGEABLE_STATUSES.includes(acc.status)) {
        const r = await retentionStep(pool, acc, now, ctx, purge, log, files);
        if (r) out.retention[r] = (out.retention[r] || 0) + 1;
      }
    } catch (err) {
      out.errors++;
      log(`[billing] retention ${acc.id}: ${err.message}`);
    }
  }
  // 3. sub-accounts whose undo window passed, agencies whose owner asked for deletion (src/billing/accountDeletion.js:
  //    grace checked, audited; without purgeRequested a dry run that only counts them)
  try {
    const { deletionSweep } = await import("./accountDeletion.js");
    const d = await deletionSweep(pool, { now, apply: purgeRequested, files, log });
    out.sub_accounts_purged = d.sub_accounts.purged.length;
    out.sub_accounts_purge_due = purgeRequested ? d.sub_accounts.partial.length : d.sub_accounts.due.length;
    out.agencies_purged = d.agencies.purged.length;
    out.agencies_purge_due = purgeRequested ? d.agencies.partial.length : d.agencies.due.length;
    out.deletion_refused = d.sub_accounts.refused.length + d.agencies.refused.length;
    for (const r of d.sub_accounts.results) await logEvent(pool, r.complete ? "sub_account.purged" : "sub_account.purge_partial", { id: `sub_${r.id}`, agency_id: r.agency_id }, { complete: r.complete, deleted: r.deleted, blocked: r.blocked });
    for (const r of d.agencies.results) await logEvent(pool, r.complete ? "agency.purged" : "agency.purge_partial", { id: `agency_${r.agency_id}`, agency_id: r.agency_id }, r);
  } catch (err) {
    out.errors++;
    log(`[billing] deletion sweep: ${err.message}`);
  }
  // 4. empty wallets that pause sending: one notice per account and month
  const empty = await pool.query("SELECT * FROM billing_accounts WHERE balance_micros <= 0 AND coalesce((doc->'wallet'->>'block_on_empty')::boolean, true) AND status IN ('active', 'trialing', 'past_due') AND scope = 'agency'");
  for (const row of empty.rows) {
    const acc = accountFromRow(row);
    const used = await pool.query("SELECT 1 FROM usage_events WHERE agency_id = $1 AND billed LIMIT 1", [acc.agency_id]);
    if (!used.rows[0]) continue; // never used platform-paid services: nothing is paused for them
    out.low_balance += await queueNotice(pool, { id: `low_balance:${acc.id}:${core.periodKey(now)}`, kind: "low_balance", acc, data: { balance_micros: acc.wallet.balance_micros }, ...ctx });
  }
  return out;
}

export { isDue, isoOrNull, agencyKey };
